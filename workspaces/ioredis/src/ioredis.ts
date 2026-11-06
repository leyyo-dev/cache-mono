import { config, DeveloperError, logger } from '@leyyo/core';
import { CacheConnection, CacheSetup, type CacheSetupOptions } from '@leyyo/cache';
import { Redis, type RedisOptions } from 'ioredis';
import { IoRedisConfig } from './config/ioredis.config.ts';

/** The options of `.ioredis(...)`: the options of ioredis and the URL it takes on its own. */
export type IoRedisOptions = RedisOptions & {
  /** `redis://user:password@host:6379/0`; `IOREDIS_URL` when missing. */
  readonly url?: string;
};

/** Options an ioredis setup collects, by setup method. */
export interface IoRedisSetupOptions extends CacheSetupOptions {
  readonly ioredis?: IoRedisOptions;
}

/** The setup of `IoRedisCache`: `.ioredis(...)`, `.cache(...)`, `.attach()`. */
export class IoRedisSetup extends CacheSetup<IoRedisCache, IoRedisSetupOptions> {
  /**
   * The options of ioredis, passed through, and the URL. Leyyo sets `lazyConnect`,
   * `enableOfflineQueue` and `keyPrefix`; given ones are ignored with a warning.
   */
  ioredis(options: IoRedisOptions): this {
    return this.set('ioredis', options);
  }
}

// Writes the value unless the remembered revision is higher; both keys get the TTL.
const SET_IF_NEWER = `
local current = redis.call('GET', KEYS[2])
if current and tonumber(current) > tonumber(ARGV[2]) then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1`;

// Removes the value and remembers the higher of the current and the given revision.
const RETIRE = `
local current = tonumber(redis.call('GET', KEYS[2]) or '-1')
local revision = tonumber(ARGV[1])
if current > revision then revision = current end
redis.call('DEL', KEYS[1])
redis.call('SET', KEYS[2], revision, 'EX', ARGV[2])
return 1`;

// Options Leyyo owns: the prefix comes from `.cache(...)`, the connection opens with the lifecycle
// and commands fail at once while it is down.
const OWNED = ['lazyConnect', 'enableOfflineQueue', 'keyPrefix'] as const;

const log = logger.named('leyyo.cache.ioredis');

/** The key that remembers the revision of a value key. */
const revisionKey = (key: string): string => `${key}#rev`;

/**
 * A cache connection to Redis through ioredis:
 * `IoRedisCache.create('main').ioredis({ url }).cache({ prefix }).attach()`. Without a URL in code
 * it reads `IOREDIS_URL` when it connects. Commands fail at once while the connection is down (no
 * offline queue); ioredis reconnects on its own. The value and the revision of `setIfNewer` live
 * in two keys, so Redis Cluster is not supported yet.
 */
export class IoRedisCache extends CacheConnection<Redis> {
  private readonly _options: IoRedisOptions;
  private _client: Redis | undefined;

  /** The setup of an ioredis cache. */
  static create(name?: string): IoRedisSetup {
    return new IoRedisSetup(name, (o, n) => new IoRedisCache(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<IoRedisSetupOptions>) {
    super('ioredis', name, options.cache);
    this._options = options.ioredis ?? {};
  }

  /**
   * The ioredis client.
   * @throws {DeveloperError} `leyyo.cache.ioredis.not-connected` before `connect`.
   */
  get native(): Redis {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.ioredis.not-connected',
        'The ioredis client exists once the connection is opened',
        { cache: this.name },
      );
    }
    return this._client;
  }

  /**
   *
   */
  get isConnected(): boolean {
    return this._client?.status === 'ready';
  }

  /**
   * Opens the connection.
   * @throws {DeveloperError} `leyyo.cache.ioredis.missing-url` when neither the code nor
   * `IOREDIS_URL` gives a URL.
   */
  async connect(): Promise<void> {
    if (this._client !== undefined) {
      return;
    }
    // ioredis types `replyMapping` without `undefined`, so it is passed only when given.
    const { url: given, replyMapping, ...options } = this._options;
    const url = given ?? config.get(IoRedisConfig).url;
    if (url === undefined) {
      throw new DeveloperError(
        'leyyo.cache.ioredis.missing-url',
        'Give a Redis URL in .ioredis({ url }) or IOREDIS_URL',
        { cache: this.name },
      );
    }
    const ignored = OWNED.filter((k) => options[k] !== undefined);
    if (ignored.length > 0) {
      log.warn('ioredis options owned by leyyo are ignored', { cache: this.name, ignored });
    }
    const client = new Redis(url, {
      ...options,
      ...(replyMapping === undefined ? {} : { replyMapping }),
      lazyConnect: true,
      enableOfflineQueue: false,
      keyPrefix: '',
    });
    client.on('error', (e: unknown) => {
      log.warn('ioredis connection failed', e instanceof Error ? e : undefined, {
        cache: this.name,
      });
    });
    this._client = client;
    try {
      await client.connect();
    } catch (e) {
      this._client = undefined;
      client.disconnect();
      throw e;
    }
  }

  /**
   *
   */
  async close(): Promise<void> {
    const client = this._client;
    this._client = undefined;
    if (client === undefined) {
      return;
    }
    if (client.status === 'ready') {
      await client.quit();
    } else {
      client.disconnect();
    }
  }

  protected async sendPing(): Promise<void> {
    await this.native.ping();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return (await this.native.get(key)) ?? undefined;
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    const values = await this.native.mget([...keys]);
    return values.map((v) => v ?? undefined);
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    const multi = this.native.multi();
    for (const [key, value] of entries) {
      multi.set(key, value, 'EX', ttlSeconds);
    }
    this._results(await multi.exec());
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const written = await this.native.eval(
      SET_IF_NEWER,
      2,
      key,
      revisionKey(key),
      value,
      String(revision),
      String(ttlSeconds),
    );
    return written === 1;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    await this.native.eval(RETIRE, 2, key, revisionKey(key), String(revision), String(ttlSeconds));
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    const [count] = this._results(
      await this.native
        .multi()
        .del(...keys)
        .del(...keys.map(revisionKey))
        .exec(),
    );
    return Number(count);
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    this._results(
      await this.native
        .multi()
        .sadd(key, ...members)
        .expire(key, ttlSeconds)
        .exec(),
    );
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.smembers(key);
  }

  /** The replies of a transaction; ioredis answers each command with `[error, reply]`. */
  private _results(replies: [Error | null, unknown][] | null): unknown[] {
    if (replies === null) {
      throw new DeveloperError(
        'leyyo.cache.ioredis.transaction-aborted',
        'A transaction without WATCH was aborted',
        { cache: this.name },
      );
    }
    return replies.map(([e, reply]) => {
      if (e !== null) {
        throw e;
      }
      return reply;
    });
  }
}
