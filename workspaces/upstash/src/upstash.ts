import { DeveloperError, transportPolicy } from '@leyyo/core';
import {
  CacheBase,
  CacheServerError,
  CacheSetup,
  cacheRedisKit,
  type CacheErrorClass,
  type CacheSettings,
} from '@leyyo/cache';
import type { errors as UpstashErrors, Redis, RedisConfigNodejs } from '@upstash/redis';
import { CacheUpstashConfig, type CacheUpstashOptions } from './config/upstash.config.ts';

/**
 * What `.native(...)` takes: the options of `new Redis(...)` of `@upstash/redis`, without the URL
 * and the token of the options and without `automaticDeserialization`, which Leyyo turns off.
 */
export type CacheUpstashNative = Omit<
  RedisConfigNodejs,
  'url' | 'token' | 'automaticDeserialization'
>;

/** The keys `SCAN` looks at in one step of `deleteByPrefix`. */
const SCAN_COUNT = 500;

/** What the library adds to a message from the command or the answer: keys and values. */
const QUOTED_DATA = /, command was: [\s\S]*$|^(Unable to parse response body): [\s\S]*$/;

/** Error replies of the REST API that are about the token, not a command. */
const TOKEN_REPLIES = /^(Invalid token|Unauthorized|WRONGPASS|NOPERM)/i;

/**
 * The setup of `CacheUpstash`: `.configure(...)`, `.native(...)` with the options of
 * `@upstash/redis` (Leyyo sets the URL, the token and `automaticDeserialization: false`),
 * `.attach()`.
 */
export class CacheUpstashSetup extends CacheSetup<
  CacheUpstash,
  CacheUpstashOptions,
  CacheUpstashOptions,
  CacheUpstashNative
> {}

/**
 * A cache connection to Upstash Redis over its REST API (HTTP), through `@upstash/redis`:
 * `CacheUpstash.create().configure(CACHE_UPSTASH_CONFIG).attach()` reads `CACHE_UPSTASH_*`,
 * `.configure({ url, token, prefix })` takes the options. Every command is one HTTPS request, so
 * it runs where no socket stays open (serverless functions, edge runtimes). The scripts of the
 * Redis drivers (`EVAL`) keep the revision-guarded writes and the links atomic; several writes go
 * as one transaction (`MULTI` of the REST API).
 */
export class CacheUpstash extends CacheBase<Redis, CacheUpstashOptions> {
  private readonly _library: CacheUpstashNative;
  private _client: Redis | undefined;
  private _errors: typeof UpstashErrors | undefined;

  /** The setup of an Upstash Redis cache. */
  static create(name?: string): CacheUpstashSetup {
    return new CacheUpstashSetup(
      name,
      (settings, n, library) => new CacheUpstash(n, settings, library),
      CacheUpstashConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheUpstashOptions, CacheUpstashOptions>,
    library: CacheUpstashNative | undefined,
  ) {
    super('upstash', name, settings, library);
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
  protected override toOptions(values: CacheUpstashOptions): CacheUpstashOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback
   * the URL is `https://` (the certificate verified by `fetch`), unless the connection has an
   * exception (`insecure`). The token is a credential.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: CacheUpstashOptions): void {
    transportPolicy.check({
      kind: 'upstash',
      name: this.name,
      address: options.url,
      tls: /^https:/i.test(options.url) ? 'verified' : 'none',
      hasCredentials: true,
      insecure: options.insecure,
      setting: 'CACHE_UPSTASH_URL (https://), or CACHE_UPSTASH_INSECURE_REASON',
    });
  }

  /**
   * The `@upstash/redis` client.
   * @throws {DeveloperError} `leyyo.cache.not-open` before `connect`.
   */
  get native(): Redis {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.not-open',
        'The Upstash client exists once the connection is opened',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client is made when the connection opens: at bootstrap for an eager connection, else on its first command.',
          fix: 'Await connection.connect() before reading .native, read it after a command, or open the connection at start with .configure({ eager: true }) (CACHE_UPSTASH_EAGER=true); check isConnected when unsure.',
        },
      );
    }
    return this._client;
  }

  /** Whether the client is made; the REST API keeps no connection open. */
  get isConnected(): boolean {
    return this._client !== undefined;
  }

  protected override readonly canAbortOpen = true;

  /**
   * Makes the client of the options and asks the database for a `PING`; loads `@upstash/redis` on
   * the first open. The library retries nothing (`retry: false` unless `.native(...)` sets it):
   * a failed request fails the command, as with a socket. Its telemetry is off unless
   * `.native(...)` turns it on.
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this._client !== undefined) {
      return;
    }
    const { url, token } = this.resolved();
    this.warnOwned(this._library, ['automaticDeserialization']);
    // Loaded on the first open: an application whose connection never opens never loads it.
    const { Redis: Client, errors } = await import('@upstash/redis');
    this._errors = errors;
    signal?.throwIfAborted();
    const client = new Client({
      retry: false,
      enableTelemetry: false,
      ...this._library,
      url,
      token,
      automaticDeserialization: false,
    });
    await this.timed('connect', () => client.ping());
    signal?.throwIfAborted();
    this._client = client;
  }

  /**
   * An error reply of the REST API (`UpstashError`): a limit (`OOM`, `BUSY`, a daily or request
   * limit of the plan) is `CacheQuotaError`, a refused token `CacheServerError` (it never marks
   * the connection down), any other reply `CacheServerError`. A failed request (no network, a
   * refused socket) is left to `CacheUnavailableError`.
   */
  protected override errorClassOf(e: unknown): CacheErrorClass | undefined {
    const errors = this._errors;
    if (errors === undefined || !(e instanceof errors.UpstashError)) {
      return undefined;
    }
    if (TOKEN_REPLIES.test(e.message)) {
      return CacheServerError;
    }
    return /limit exceeded|max (daily )?(request|command)/i.test(e.message)
      ? cacheRedisKit.replyClassOf('OOM')
      : cacheRedisKit.replyClassOf(e.message);
  }

  /**
   * The library's error without the data it quotes: the whole command (`, command was: ...`), and
   * the body of an answer that is no JSON, with the parser's error that quotes it too.
   */
  protected override causeOf(e: unknown): unknown {
    const errors = this._errors;
    if (errors === undefined || !(e instanceof errors.UpstashError)) {
      return e;
    }
    const message = e.message.replace(QUOTED_DATA, '$1');
    if (message === e.message) {
      return e;
    }
    const clean = new errors.UpstashError(message);
    clean.name = e.name;
    // The place it was thrown at, not this one; the stack starts with the message.
    const at = e.stack?.indexOf('\n    at ') ?? -1;
    clean.stack = `${e.name}: ${message}${at < 0 ? '' : (e.stack ?? '').slice(at)}`;
    return clean;
  }

  /** Drops the client; the REST API holds no connection to close. */
  protected shut(): Promise<void> {
    this._client = undefined;
    return Promise.resolve();
  }

  protected async sendPing(): Promise<void> {
    await this.native.ping();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return cacheRedisKit.read(await this.native.get<string>(key));
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    const values = await this.native.mget<(string | null)[]>(...keys);
    return values.map((v) => cacheRedisKit.read(v));
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    const multi = this.native.multi();
    for (const [key, value] of entries) {
      multi.set(key, value, { ex: ttlSeconds });
    }
    await multi.exec();
  }

  protected async writeIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    // `null` when the key exists.
    const written = await this.native.set(key, value, { ex: ttlSeconds, nx: true });
    return written === 'OK';
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const written = await this.native.eval(
      cacheRedisKit.setIfNewer,
      [key],
      [value, String(revision), String(ttlSeconds)],
    );
    return written === 1;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    await this.native.eval(cacheRedisKit.retire, [key], [String(revision), String(ttlSeconds)]);
  }

  protected async removeIfEqual(key: string, value: string): Promise<boolean> {
    const removed = await this.native.eval(cacheRedisKit.deleteIfEqual, [key], [value]);
    return removed === 1;
  }

  /** The driver can find keys by a pattern (`SCAN`). */
  protected override readonly hasScan = true;

  protected override async removeMatching(pattern: string): Promise<number> {
    let count = 0;
    let cursor = '0';
    // A sweep takes as long as the keys need; each of its requests is bounded on its own.
    const op = 'deleteByPrefix';
    do {
      const [next, keys] = await this.timed(op, () =>
        this.native.scan(cursor, { match: pattern, count: SCAN_COUNT }),
      );
      cursor = next;
      if (keys.length > 0) {
        count += await this.timed(op, () => this.native.unlink(...keys));
      }
    } while (cursor !== '0');
    return count;
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    return this.native.del(...keys);
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    const [first, ...rest] = members;
    if (first === undefined) {
      return;
    }
    await this.native
      .multi()
      .sadd(key, first, ...rest)
      .expire(key, ttlSeconds)
      .exec();
  }

  protected override async readLinked(link: string): Promise<string | undefined> {
    const value = await this.native.eval<[], string | null>(cacheRedisKit.follow, [link], []);
    return cacheRedisKit.read(value);
  }

  protected override async writeLinked(
    target: string,
    links: readonly string[],
    ref: string,
    value: string | undefined,
    ttlSeconds: number,
    revision?: number,
  ): Promise<boolean> {
    const written = await this.native.eval(
      cacheRedisKit.setLinked,
      [target, ref, ...links],
      [
        String(ttlSeconds),
        value ?? '',
        value === undefined ? '0' : '1',
        revision === undefined ? '' : String(revision),
      ],
    );
    return written === 1;
  }

  protected override async removeMembers(key: string, members: readonly string[]): Promise<void> {
    const [first, ...rest] = members;
    if (first !== undefined) {
      await this.native.srem(key, first, ...rest);
    }
  }

  protected override async removeRefs(
    refs: readonly string[],
    keys: readonly string[],
  ): Promise<void> {
    await this.native.eval(cacheRedisKit.purge, [...refs, ...keys], [String(refs.length)]);
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.smembers(key);
  }
}
