import { config, DeveloperError, logger } from '@leyyo/core';
import {
  CacheConnection,
  CacheSetup,
  CacheUnavailableError,
  type CacheSetupOptions,
} from '@leyyo/cache';
import {
  MemcacheClient,
  type MemcacheClientOptions,
  type MultiRetrievalResponse,
  type RetrievalCommandResponse,
} from 'memcache-client';
import { MemcachedConfig } from './config/memcached.config.ts';

/** The options of `.memcached(...)`: those of memcache-client, its `server` optional. */
export type MemcachedOptions = Omit<MemcacheClientOptions, 'server'> &
  Partial<Pick<MemcacheClientOptions, 'server'>>;

/** Options a Memcached setup collects, by setup method. */
export interface MemcachedSetupOptions extends CacheSetupOptions {
  readonly memcached?: MemcachedOptions;
}

/** The setup of `MemcachedCache`: `.memcached(...)`, `.cache(...)`, `.attach()`. */
export class MemcachedSetup extends CacheSetup<MemcachedCache, MemcachedSetupOptions> {
  /**
   * The options of memcache-client, passed through; `MEMCACHED_SERVER` when `server` is missing.
   * Leyyo sets `ignoreNotStored` and the lifetime of every write.
   */
  memcached(options: MemcachedOptions): this {
    return this.set('memcached', options);
  }
}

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
// Read-check-write rounds before a write that keeps losing to others gives up.
const MAX_ATTEMPTS = 16;
// Replies memcache-client turns into errors; the driver expects them while checking and setting.
const MISSES = new Set(['NOT_STORED', 'EXISTS', 'NOT_FOUND']);

const log = logger.named('leyyo.cache.memcached');

/**
 * A cache connection to Memcached through memcache-client:
 * `MemcachedCache.create('main').memcached({ server }).cache({ prefix }).attach()`. Without a
 * server in code it reads `MEMCACHED_SERVER` when it connects.
 *
 * Memcached has no sets and no scripts, so a key holds one encoded text: a value, a value with its
 * revision, a retired revision or a set. Revision-guarded writes and sets read, check and write
 * with CAS, retrying when another writer came first; a plain `set` replaces a remembered revision.
 * memcache-client has no SASL; use TLS (`tls`) and a private network.
 */
export class MemcachedCache extends CacheConnection<MemcacheClient> {
  private readonly _options: MemcachedOptions;
  private _client: MemcacheClient | undefined;

  /** The setup of a Memcached cache. */
  static create(name?: string): MemcachedSetup {
    return new MemcachedSetup(name, (o, n) => new MemcachedCache(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<MemcachedSetupOptions>) {
    super('memcached', name, options.cache);
    this._options = options.memcached ?? {};
  }

  /**
   * The memcache-client client.
   * @throws {DeveloperError} `leyyo.cache.memcached.not-connected` before `connect`.
   */
  get native(): MemcacheClient {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.memcached.not-connected',
        'The Memcached client exists once the connection is opened',
        { cache: this.name },
      );
    }
    return this._client;
  }

  /**
   *
   */
  get isConnected(): boolean {
    return this._client !== undefined;
  }

  /**
   * Opens the connection and asks the server for its version.
   * @throws {DeveloperError} `leyyo.cache.memcached.missing-server` when neither the code nor
   * `MEMCACHED_SERVER` gives a server.
   */
  async connect(): Promise<void> {
    if (this._client !== undefined) {
      return;
    }
    const server = this._options.server ?? config.get(MemcachedConfig).server;
    if (server === undefined) {
      throw new DeveloperError(
        'leyyo.cache.memcached.missing-server',
        'Give a Memcached server in .memcached({ server }) or MEMCACHED_SERVER',
        { cache: this.name },
      );
    }
    if (this._options.ignoreNotStored !== undefined) {
      log.warn('memcache-client options owned by leyyo are ignored', {
        cache: this.name,
        ignored: ['ignoreNotStored'],
      });
    }
    const client = new MemcacheClient({ ...this._options, server, ignoreNotStored: false });
    try {
      await client.version();
    } catch (e) {
      client.shutdown();
      throw e;
    }
    this._client = client;
  }

  /**
   *
   */
  close(): Promise<void> {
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

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const text = this._encode({ kind: 'value', value, revision });
    const written = await this._update(key, ttlSeconds, (entry) => {
      const current = entry !== undefined && entry.kind !== 'set' ? entry.revision : undefined;
      return current !== undefined && current > revision ? undefined : text;
    });
    // Losing to other writers every time only leaves the value out of the cache.
    return written === true;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    const written = await this._update(key, ttlSeconds, (entry) => {
      const current = entry !== undefined && entry.kind !== 'set' ? entry.revision : undefined;
      return this._encode({ kind: 'retired', revision: Math.max(current ?? revision, revision) });
    });
    this._assertWritten(written, 'retire');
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

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    const written = await this._update(key, ttlSeconds, (entry) => {
      const current = entry?.kind === 'set' ? entry.members : [];
      return this._encode({ kind: 'set', members: [...new Set([...current, ...members])] });
    });
    this._assertWritten(written, 'addToSet');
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

  private _assertWritten(written: boolean | undefined, op: string): void {
    if (written === undefined) {
      // Other writers kept changing the key.
      throw new CacheUnavailableError({ cache: this.name, op, attempts: MAX_ATTEMPTS });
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
      const members: unknown = JSON.parse(text.slice(1));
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
        { cache: this.name, bytes: Buffer.byteLength(key) },
      );
    }
    return key;
  }
}
