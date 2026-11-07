import { config, DeveloperError, logger } from '@leyyo/core';
import { CacheConnection, CacheSetup, type CacheSetupOptions } from '@leyyo/cache';
import {
  createClient,
  type RedisClientOptions,
  type RedisClusterType,
  type RedisFunctions,
  type RedisModules,
  type RedisScripts,
  type TypeMapping,
} from 'redis';
import { RedisConfig } from './config/redis.config.ts';

/** The client of node-redis. */
export type RedisClient = ReturnType<typeof createClient>;

/**
 * The cluster client of node-redis, as `createCluster(options)` gives it, for packages that build
 * on this one without installing node-redis (the Redis Cluster pub/sub of leyyo/pubsub-mono).
 */
export type RedisClusterClient = RedisClusterType<
  RedisModules,
  RedisFunctions,
  RedisScripts,
  3,
  TypeMapping
>;

/** Options a Redis setup collects, by setup method. */
export interface RedisSetupOptions extends CacheSetupOptions {
  readonly redis?: RedisClientOptions;
}

/** The setup of `RedisCache`: `.redis(...)`, `.cache(...)`, `.attach()`. */
export class RedisSetup extends CacheSetup<RedisCache, RedisSetupOptions> {
  /** The options of node-redis's `createClient`, passed through; Leyyo sets `disableOfflineQueue`. */
  redis(options: RedisClientOptions): this {
    return this.set('redis', options);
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

const log = logger.named('leyyo.cache.redis');

/** The key that remembers the revision of a value key. */
const revisionKey = (key: string): string => `${key}#rev`;

/**
 * A cache connection to Redis through node-redis:
 * `RedisCache.create('main').redis({ url }).cache({ prefix }).attach()`. Without a URL in code it
 * reads `REDIS_URL` when it connects. Commands fail at once while the connection is down
 * (no offline queue). The value and the revision of `setIfNewer` live in two keys, so Redis
 * Cluster is not supported yet.
 */
export class RedisCache extends CacheConnection<RedisClient> {
  private readonly _options: RedisClientOptions;
  private _client: RedisClient | undefined;

  /** The setup of a Redis cache. */
  static create(name?: string): RedisSetup {
    return new RedisSetup(name, (o, n) => new RedisCache(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<RedisSetupOptions>) {
    super('redis', name, options.cache);
    this._options = options.redis ?? {};
  }

  /**
   * The node-redis client.
   * @throws {DeveloperError} `leyyo.cache.redis.not-connected` before `connect`.
   */
  get native(): RedisClient {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.redis.not-connected',
        'The Redis client exists once the connection is opened',
        { cache: this.name },
      );
    }
    return this._client;
  }

  /**
   *
   */
  get isConnected(): boolean {
    return this._client?.isReady ?? false;
  }

  /**
   * Opens the connection.
   * @throws {DeveloperError} `leyyo.cache.redis.missing-url` when neither the code nor `REDIS_URL`
   * gives a URL.
   */
  async connect(): Promise<void> {
    if (this._client?.isOpen === true) {
      return;
    }
    const url = this._options.url ?? config.get(RedisConfig).url;
    if (url === undefined) {
      throw new DeveloperError(
        'leyyo.cache.redis.missing-url',
        'Give a Redis URL in .redis({ url }) or REDIS_URL',
        { cache: this.name },
      );
    }
    const client = createClient({ ...this._options, url, disableOfflineQueue: true });
    client.on('error', (e: unknown) => {
      log.warn('redis connection failed', e instanceof Error ? e : undefined, { cache: this.name });
    });
    this._client = client;
    await client.connect();
  }

  /**
   *
   */
  async close(): Promise<void> {
    const client = this._client;
    this._client = undefined;
    if (client?.isOpen === true) {
      await client.close();
    }
  }

  protected async sendPing(): Promise<void> {
    await this.native.ping();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return (await this.native.get(key)) ?? undefined;
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    const values = await this.native.mGet([...keys]);
    return values.map((v) => v ?? undefined);
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    const multi = this.native.multi();
    for (const [key, value] of entries) {
      multi.set(key, value, { expiration: { type: 'EX', value: ttlSeconds } });
    }
    await multi.exec();
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const written = await this.native.sendCommand<number>([
      'EVAL',
      SET_IF_NEWER,
      '2',
      key,
      revisionKey(key),
      value,
      String(revision),
      String(ttlSeconds),
    ]);
    return written === 1;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    await this.native.sendCommand([
      'EVAL',
      RETIRE,
      '2',
      key,
      revisionKey(key),
      String(revision),
      String(ttlSeconds),
    ]);
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    const [count] = await this.native
      .multi()
      .del([...keys])
      .del(keys.map(revisionKey))
      .exec();
    return Number(count);
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    await this.native
      .multi()
      .sAdd(key, [...members])
      .expire(key, ttlSeconds)
      .exec();
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.sMembers(key);
  }
}
