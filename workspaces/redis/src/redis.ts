import { DeveloperError, logger } from '@leyyo/core';
import { CacheBase, CacheSetup, type CacheSettings } from '@leyyo/cache';
import {
  createClient,
  type RedisClientOptions,
  type RedisClusterType,
  type RedisFunctions,
  type RedisModules,
  type RedisScripts,
  type TypeMapping,
} from 'redis';
import { CacheRedisConfig, type CacheRedisOptions } from './config/redis.config.ts';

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

/**
 * The setup of `CacheRedis`: `.configure(...)`, `.native(...)` with the options of node-redis's
 * `createClient` (Leyyo sets `url` from the options and `disableOfflineQueue`), `.attach()`.
 */
export class CacheRedisSetup extends CacheSetup<
  CacheRedis,
  CacheRedisOptions,
  CacheRedisOptions,
  RedisClientOptions
> {}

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

// Removes reference sets with the keys they hold, and keys, in one atomic command: KEYS are the
// sets first (ARGV[1] of them), then the keys. The members are full keys (`addRefs`).
const PURGE = `
local refs = tonumber(ARGV[1])
for i = 1, refs do
  local members = redis.call('SMEMBERS', KEYS[i])
  for _, member in ipairs(members) do
    redis.call('DEL', member)
  end
  redis.call('DEL', KEYS[i])
end
for i = refs + 1, #KEYS do
  redis.call('DEL', KEYS[i])
end
return 1`;

// Writes links to a target in one atomic command: KEYS[1] the target, KEYS[2] its reference,
// KEYS[3..] the links; ARGV[1] the TTL, ARGV[2] the value of the target when ARGV[3] is '1'.
const SET_LINKED = `
local ttl = ARGV[1]
if ARGV[3] == '1' then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ttl)
end
for i = 3, #KEYS do
  redis.call('SET', KEYS[i], KEYS[1], 'EX', ttl)
  redis.call('SADD', KEYS[2], KEYS[i])
end
if #KEYS > 2 then
  redis.call('EXPIRE', KEYS[2], ttl)
end
return 1`;

// Follows a link in one atomic command: KEYS[1] holds a full key; answers its value, or nil
// without the link or its target, removing a link whose target is gone, from the reference of
// the target too (<head>:@:<id> -> <head>:$:<id>).
const FOLLOW = `
local target = redis.call('GET', KEYS[1])
if not target then
  return false
end
local value = redis.call('GET', target)
if not value then
  redis.call('DEL', KEYS[1])
  local head, id = string.match(target, '^(.*):@:([^:]*)$')
  if head then
    redis.call('SREM', head .. ':$:' .. id, KEYS[1])
  end
end
return value`;

const log = logger.named('leyyo.cache.redis');

/** The key that remembers the revision of a value key. */
const revisionKey = (key: string): string => `${key}#rev`;

/**
 * A cache connection to Redis through node-redis:
 * `CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach()` reads `CACHE_REDIS_*`,
 * `.configure({ url, prefix })` takes the options. Commands fail at once while the connection is
 * down (no offline queue). The value and the revision of `setIfNewer` live in two keys, so Redis
 * Cluster is not supported yet.
 */
export class CacheRedis extends CacheBase<RedisClient, CacheRedisOptions> {
  private readonly _library: RedisClientOptions;
  private _client: RedisClient | undefined;
  // Lost after it was ready: told once, and once again when it is back.
  private _isLost = false;

  /** The setup of a Redis cache. */
  static create(name?: string): CacheRedisSetup {
    return new CacheRedisSetup(
      name,
      (settings, n, library) => new CacheRedis(n, settings, library),
      CacheRedisConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheRedisOptions, CacheRedisOptions>,
    library: RedisClientOptions | undefined,
  ) {
    super('redis', name, settings, library);
    this._library = library ?? {};
  }

  /**
   * The node-redis client.
   * @throws {DeveloperError} `leyyo.cache.not-open` before `connect`.
   */
  get native(): RedisClient {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.not-open',
        'The Redis client exists once the connection is opened',
        {
          cache: this.name,
          hint: 'The connection opens at bootstrap; before that it has no node-redis client.',
          fix: 'Use the connection after the application has started (in a handler or an @OnReady method), not while modules load or in a constructor; check isConnected when unsure.',
        },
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
   * Opens the connection, with the URL of the options (`.native(...)` cannot override it).
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(): Promise<void> {
    if (this._client?.isOpen === true) {
      return;
    }
    const { url } = this.resolved();
    if (this._library.url !== undefined) {
      log.warn('url of .native(...) is overridden by the options', { cache: this.name });
    }
    const client = createClient({ ...this._library, url, disableOfflineQueue: true });
    let wasReady = false;
    // Every failed try of the reconnect is an `error` event; only the loss and the return are
    // told. A first connect that fails throws to the caller instead.
    client.on('error', (e: unknown) => {
      if (!wasReady || client.isReady || this._isLost || this._client !== client) {
        return;
      }
      this._isLost = true;
      log.warn('cache connection lost, reconnecting', e instanceof Error ? e : undefined, {
        cache: this.name,
      });
    });
    client.on('ready', () => {
      wasReady = true;
      if (this._isLost) {
        this._isLost = false;
        log.info('cache connection is back', { cache: this.name });
      }
    });
    this._client = client;
    await client.connect();
  }

  /** Closes the connection. */
  protected async shut(): Promise<void> {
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

  protected override async readLinked(link: string): Promise<string | undefined> {
    const value = await this.native.sendCommand<string | null>(['EVAL', FOLLOW, '1', link]);
    return value ?? undefined;
  }

  protected override async writeLinked(
    target: string,
    links: readonly string[],
    ref: string,
    value: string | undefined,
    ttlSeconds: number,
  ): Promise<void> {
    await this.native.sendCommand([
      'EVAL',
      SET_LINKED,
      String(links.length + 2),
      target,
      ref,
      ...links,
      String(ttlSeconds),
      value ?? '',
      value === undefined ? '0' : '1',
    ]);
  }

  protected override async removeMembers(key: string, members: readonly string[]): Promise<void> {
    await this.native.sRem(key, [...members]);
  }

  protected override async removeRefs(
    refs: readonly string[],
    keys: readonly string[],
  ): Promise<void> {
    await this.native.sendCommand([
      'EVAL',
      PURGE,
      String(refs.length + keys.length),
      ...refs,
      ...keys,
      String(refs.length),
    ]);
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.sMembers(key);
  }
}
