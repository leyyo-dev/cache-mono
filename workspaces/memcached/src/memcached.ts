import { DeveloperError, transportPolicy, type TransportTls } from '@leyyo/core';
import {
  CacheBase,
  CacheConflictError,
  CacheQuotaError,
  CacheServerError,
  CacheSetup,
  type CacheErrorClass,
  type CacheSettings,
} from '@leyyo/cache';
import type {
  MemcacheClient,
  MemcacheClientOptions,
  MultiRetrievalResponse,
  RetrievalCommandResponse,
} from 'memcache-client';
import { CacheMemcachedConfig, type CacheMemcachedOptions } from './config/memcached.config.ts';

/** What `.native(...)` takes: the options of memcache-client, without the server of the options. */
export type CacheMemcachedNative = Omit<MemcacheClientOptions, 'server'>;

/**
 * The setup of `CacheMemcached`: `.configure(...)`, `.native(...)` with the options of
 * memcache-client (Leyyo sets `ignoreNotStored` and the lifetime of every write), `.attach()`.
 */
export class CacheMemcachedSetup extends CacheSetup<
  CacheMemcached,
  CacheMemcachedOptions,
  CacheMemcachedOptions,
  CacheMemcachedNative
> {}

/** What a key holds, decoded from its stored text. */
type Entry =
  | { readonly kind: 'value'; readonly value: string; readonly revision?: number }
  | { readonly kind: 'retired'; readonly revision: number }
  | { readonly kind: 'set'; readonly members: readonly string[] };

/** A read with the CAS token of the key. */
interface Versioned {
  readonly entry: Entry | undefined;
  readonly casUniq: string | number;
}

// Memcached keeps a TTL above 30 days as a Unix time.
const MAX_RELATIVE_TTL = 30 * 24 * 60 * 60;
// Keys are at most 250 bytes, without whitespace or control characters.
const MAX_KEY_BYTES = 250;
const INVALID_KEY = /[\s\p{Cc}]/u;
// A lifetime that expires a key at once (Memcached takes a negative one so).
const EXPIRE_NOW = -1;
// Read-check-write rounds before a write that keeps losing to others gives up.
const MAX_ATTEMPTS = 16;

/** memcache-client's own limit for opening a socket when `.native(...)` sets none (its default). */
const CONNECT_TIMEOUT_MS = 5000;
// Replies memcache-client turns into errors; the driver expects them while checking and setting.
const MISSES = new Set(['NOT_STORED', 'EXISTS', 'NOT_FOUND']);
// A `SERVER_ERROR` reply that a limit of the server causes: no memory left, a value too large.
const LIMIT_REPLY = /out of memory|too large|busy/i;

/**
 * A cache connection to Memcached through memcache-client:
 * `CacheMemcached.create().configure(CACHE_MEMCACHED_CONFIG).attach()` reads `CACHE_MEMCACHED_*`,
 * `.configure({ server, prefix })` takes the options.
 *
 * Memcached has no sets and no scripts, so a key holds one encoded text: a value, a value with its
 * revision, a retired revision or a set. Revision-guarded writes and sets read, check and write
 * with CAS, retrying when another writer came first; a plain `set` replaces a remembered revision.
 * memcache-client has no SASL; use TLS (`tls`) and a private network.
 */
export class CacheMemcached extends CacheBase<MemcacheClient, CacheMemcachedOptions> {
  private readonly _library: CacheMemcachedNative;
  private _client: MemcacheClient | undefined;

  /** The setup of a Memcached cache. */
  static create(name?: string): CacheMemcachedSetup {
    return new CacheMemcachedSetup(
      name,
      (settings, n, library) => new CacheMemcached(n, settings, library),
      CacheMemcachedConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemcachedOptions, CacheMemcachedOptions>,
    library: CacheMemcachedNative | undefined,
  ) {
    super('memcached', name, settings, library);
    this._library = library ?? {};
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: CacheMemcachedOptions): CacheMemcachedOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes with TLS (`tls` of `.native(...)`) and the certificate verified, unless it has an exception
   * (`insecure`). memcache-client has no SASL, so the connection carries no credentials.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: CacheMemcachedOptions): void {
    const own = this._library.tls;
    const tls: TransportTls =
      own === undefined ? 'none' : own.rejectUnauthorized === false ? 'unverified' : 'verified';
    transportPolicy.check({
      kind: 'memcached',
      name: this.name,
      address: options.server,
      tls,
      hasCredentials: false,
      insecure: options.insecure,
      setting:
        'the tls of .native(...) (a private CA: tls: { ca }), or CACHE_MEMCACHED_INSECURE_REASON',
    });
  }

  /**
   * The memcache-client client.
   * @throws {DeveloperError} `leyyo.cache.not-open` before `connect`.
   */
  get native(): MemcacheClient {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.not-open',
        'The Memcached client exists once the connection is opened',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client is made when the connection opens: at bootstrap for an eager connection, else on its first command.',
          fix: 'Await connection.connect() before reading .native, read it after a command, or open the connection at start with .configure({ eager: true }) (CACHE_MEMCACHED_EAGER=true); check isConnected when unsure.',
        },
      );
    }
    return this._client;
  }

  /** Whether the client is open. */
  get isConnected(): boolean {
    return this._client !== undefined;
  }

  protected override readonly canAbortOpen = true;

  /**
   * Opens the connection to the server of the options and asks it for its version; loads
   * memcache-client on the first open.
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this._client !== undefined) {
      return;
    }
    const { server } = this.resolved();
    // memcache-client gives up on a command after `cmdTimeout` (5000 ms of its own) and drops the
    // socket, so the next command connects again; it takes `commandTimeoutMs` when that is set.
    const timeout = this.commandTimeoutMs;
    const timeouts = timeout > 0 ? { cmdTimeout: timeout } : {};
    this.warnOwned(this._library, ['ignoreNotStored', ...Object.keys(timeouts)]);
    // Loaded on the first open: an application whose connection never opens never loads it.
    const { MemcacheClient } = await import('memcache-client');
    signal?.throwIfAborted();
    const client = new MemcacheClient({
      ...this._library,
      ...timeouts,
      server,
      ignoreNotStored: false,
    });
    const shutdown = (): void => {
      client.shutdown();
    };
    signal?.addEventListener('abort', shutdown, { once: true });
    try {
      signal?.throwIfAborted();
      await this.timed('connect', () => client.version(), this._connectTimeoutMs());
      signal?.throwIfAborted();
      this._client = client;
    } catch (e) {
      if (!signal?.aborted) {
        shutdown();
      }
      signal?.throwIfAborted();
      throw e;
    } finally {
      signal?.removeEventListener('abort', shutdown);
    }
  }

  /** The bound of a connect: memcache-client's connect timeout and one command. */
  private _connectTimeoutMs(): number {
    const command = this.commandTimeoutMs;
    return command <= 0 ? 0 : (this._library.connectTimeout ?? CONNECT_TIMEOUT_MS) + command;
  }

  protected override isCommandTimeout(e: unknown): boolean {
    return e instanceof Error && e.message === 'Command timeout';
  }

  /**
   * An error reply of the server (memcache-client keeps its words in `cmdTokens`): a
   * `SERVER_ERROR` of a limit (out of memory, a value too large) is `CacheQuotaError`, any other
   * reply (`SERVER_ERROR`, `CLIENT_ERROR`, `ERROR`) `CacheServerError`. Every other error of
   * memcache-client (a socket that failed or closed, no server left) is left to
   * `CacheUnavailableError`.
   */
  protected override errorClassOf(e: unknown): CacheErrorClass | undefined {
    const tokens = e instanceof Error ? (e as { cmdTokens?: unknown }).cmdTokens : undefined;
    if (!Array.isArray(tokens)) {
      return undefined;
    }
    return tokens[0] === 'SERVER_ERROR' && LIMIT_REPLY.test((e as Error).message)
      ? CacheQuotaError
      : CacheServerError;
  }

  /** Closes the connection. */
  protected shut(): Promise<void> {
    const client = this._client;
    this._client = undefined;
    client?.shutdown();
    return Promise.resolve();
  }

  protected async sendPing(): Promise<void> {
    await this.native.version();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return this._value((await this._readOne(key))?.value);
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    const found = await this._readAll(keys);
    return keys.map((k) => this._value(found[k]?.value));
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    const lifetime = this._lifetime(ttlSeconds);
    await Promise.all(
      entries.map(([key, value]) =>
        this.native.set(this._check(key), this._encode({ kind: 'value', value }), { lifetime }),
      ),
    );
  }

  protected async writeIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    // `add` stores only a missing key; a value, a set or a retired revision all refuse it.
    return this._expect(
      this.native.add(this._check(key), this._encode({ kind: 'value', value }), {
        lifetime: this._lifetime(ttlSeconds),
      }),
    );
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const text = this._encode({ kind: 'value', value, revision });
    const isWritten = await this._update(key, ttlSeconds, (entry) => {
      const current = entry !== undefined && entry.kind !== 'set' ? entry.revision : undefined;
      return current !== undefined && current > revision ? undefined : text;
    });
    // Losing to other writers every time only leaves the value out of the cache.
    return isWritten === true;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    const isWritten = await this._update(key, ttlSeconds, (entry) => {
      const current = entry !== undefined && entry.kind !== 'set' ? entry.revision : undefined;
      return this._encode({ kind: 'retired', revision: Math.max(current ?? revision, revision) });
    });
    this._assertWritten(isWritten, 'retire');
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    const found = await this._readAll(keys);
    const count = keys.filter((k) => {
      const entry = this._decode(found[k]?.value);
      return entry !== undefined && entry.kind !== 'retired';
    }).length;
    await Promise.all(keys.map((k) => this._expect(this.native.delete(k))));
    return count;
  }

  protected async removeIfEqual(key: string, value: string): Promise<boolean> {
    // Memcached's text protocol has no `delete` with a CAS token: a `cas` with a negative lifetime
    // writes the key only while nobody changed it and expires it at once.
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this._readVersioned(this._check(key));
      if (current?.entry?.kind !== 'value' || current.entry.value !== value) {
        return false;
      }
      const isRemoved = await this._expect(
        this.native.cas(key, '', { lifetime: EXPIRE_NOW, casUniq: current.casUniq }),
      );
      if (isRemoved) {
        return true;
      }
    }
    // Other writers kept changing the key: a conflict, never a lost connection (`dsr.10.2`).
    throw new CacheConflictError({
      connection: this.name,
      driver: this.tech,
      op: 'deleteIfEqual',
      attempts: MAX_ATTEMPTS,
    });
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    const isWritten = await this._update(key, ttlSeconds, (entry) => {
      const current = entry?.kind === 'set' ? entry.members : [];
      return this._encode({ kind: 'set', members: [...new Set([...current, ...members])] });
    });
    this._assertWritten(isWritten, 'addToSet');
  }

  protected async readMembers(key: string): Promise<string[]> {
    const entry = this._decode((await this._readOne(key))?.value);
    return entry?.kind === 'set' ? [...entry.members] : [];
  }

  /**
   * Reads the key with its CAS token, asks `next` for the new text and writes it unless another
   * writer came in between; `true` when written, `false` when `next` refused, `undefined` when
   * every attempt lost to another writer.
   */
  private async _update(
    key: string,
    ttlSeconds: number,
    next: (entry: Entry | undefined) => string | undefined,
  ): Promise<boolean | undefined> {
    const lifetime = this._lifetime(ttlSeconds);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const current = await this._readVersioned(this._check(key));
      const text = next(current?.entry);
      if (text === undefined) {
        return false;
      }
      const isStored =
        current === undefined
          ? await this._expect(this.native.add(key, text, { lifetime }))
          : await this._expect(this.native.cas(key, text, { lifetime, casUniq: current.casUniq }));
      if (isStored) {
        return true;
      }
    }
    return undefined;
  }

  private async _readVersioned(key: string): Promise<Versioned | undefined> {
    const found = await this._maybe(this.native.gets<unknown>(key));
    return found === undefined
      ? undefined
      : { entry: this._decode(found.value), casUniq: found.casUniq };
  }

  private async _readAll(keys: readonly string[]): Promise<Partial<MultiRetrievalResponse>> {
    // Keys the server does not have are left out of the answer.
    const keyList = keys.map((k) => this._check(k));
    return (await this._maybe(this.native.get<MultiRetrievalResponse>(keyList))) ?? {};
  }

  private _readOne(key: string): Promise<RetrievalCommandResponse<unknown> | undefined> {
    return this._maybe(this.native.get<unknown>(this._check(key)));
  }

  /** memcache-client answers a missing key with `undefined`; its types do not say so. */
  private _maybe<T>(read: Promise<T>): Promise<T | undefined> {
    return read;
  }

  /** Waits for a write; `false` when the server refused it as expected (stored first, changed, missing). */
  private async _expect(write: Promise<unknown>): Promise<boolean> {
    try {
      await write;
      return true;
    } catch (e) {
      if (e instanceof Error && MISSES.has(e.message)) {
        return false;
      }
      throw e;
    }
  }

  private _assertWritten(isWritten: boolean | undefined, op: string): void {
    if (isWritten === undefined) {
      // Other writers kept changing the key: a conflict, never a lost connection (`dsr.10.2`).
      throw new CacheConflictError({
        connection: this.name,
        driver: this.tech,
        op,
        attempts: MAX_ATTEMPTS,
      });
    }
  }

  private _value(stored: unknown): string | undefined {
    const entry = this._decode(stored);
    return entry?.kind === 'value' ? entry.value : undefined;
  }

  // `=value`, `#<revision>=value`, `#<revision>` (retired) or `*<JSON array>` (a set).
  private _encode(entry: Entry): string {
    switch (entry.kind) {
      case 'value':
        return entry.revision === undefined
          ? `=${entry.value}`
          : `#${String(entry.revision)}=${entry.value}`;
      case 'retired':
        return `#${String(entry.revision)}`;
      case 'set':
        return `*${JSON.stringify(entry.members)}`;
    }
  }

  // Text the driver did not write (another client on the same keys) reads as missing.
  private _decode(stored: unknown): Entry | undefined {
    const text = Buffer.isBuffer(stored) ? stored.toString('utf8') : stored;
    if (typeof text !== 'string') {
      return undefined;
    }
    if (text.startsWith('=')) {
      return { kind: 'value', value: text.slice(1) };
    }
    if (text.startsWith('*')) {
      let members: unknown;
      try {
        members = JSON.parse(text.slice(1));
      } catch {
        // A set that is not JSON (cut short, or written by another client) reads as missing too;
        // an error here would report the connection as unavailable.
        return undefined;
      }
      return Array.isArray(members) && members.every((m) => typeof m === 'string')
        ? { kind: 'set', members }
        : undefined;
    }
    const match = /^#(\d+)(=)?/.exec(text);
    if (match?.[1] === undefined) {
      return undefined;
    }
    const revision = Number(match[1]);
    return match[2] === undefined
      ? { kind: 'retired', revision }
      : { kind: 'value', value: text.slice(match[0].length), revision };
  }

  private _lifetime(ttlSeconds: number): number {
    return ttlSeconds > MAX_RELATIVE_TTL ? Math.floor(Date.now() / 1000) + ttlSeconds : ttlSeconds;
  }

  /**
   * The key as it is, once Memcached would take it.
   * @throws {DeveloperError} `leyyo.cache.memcached.invalid-key`.
   */
  private _check(key: string): string {
    if (Buffer.byteLength(key) > MAX_KEY_BYTES || INVALID_KEY.test(key)) {
      throw new DeveloperError(
        'leyyo.cache.memcached.invalid-key',
        'A Memcached key, with its prefix, is at most 250 bytes without whitespace or control characters',
        {
          connection: this.name,
          driver: this.tech,
          bytes: Buffer.byteLength(key),
          hint: 'Memcached takes keys of at most 250 bytes, the prefix and its colon included, without spaces or control characters.',
          fix: 'Shorten the key or the prefix (CACHE_MEMCACHED_PREFIX), and leave whitespace out of it: build keys from ids, e.g. `order:${id}`, or hash a long part.',
        },
      );
    }
    return key;
  }
}
