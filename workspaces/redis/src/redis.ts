import { DeveloperError, logger } from '@leyyo/core';
import {
  CacheBase,
  CacheSetup,
  cacheRedisKit,
  type CacheSettings,
  type CacheTopology,
} from '@leyyo/cache';
import {
  createClient,
  createCluster,
  type RedisClientOptions,
  type RedisClusterType,
  type RedisFunctions,
  type RedisModules,
  type RedisScripts,
  type TypeMapping,
} from 'redis';
import { CacheRedisConfig, type CacheRedisOptions } from './config/redis.config.ts';

/** The keys `SCAN` looks at in one step of `deleteByPrefix`. */
const SCAN_COUNT = 500;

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
> {
  private _topology: CacheTopology = 'standalone';

  /**
   * The servers are a Redis Cluster: the cluster client of node-redis, the URL as its first node.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  cluster(): this {
    return this._set('cluster');
  }

  /**
   * The servers stand behind a proxy that shares the keys among them (Twemproxy): never `MULTI`,
   * and a command of several keys takes steps.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  proxy(): this {
    return this._set('proxy');
  }

  /**
   * The topology set in the setup.
   * @internal
   */
  get topology(): CacheTopology {
    return this._topology;
  }

  private _set(topology: CacheTopology): this {
    if (this._topology !== 'standalone') {
      throw new DeveloperError('leyyo.cache.topology-repeated', 'The topology is set once', {
        topology: this._topology,
        given: topology,
        hint: 'A connection has one topology; .cluster() and .proxy() exclude each other.',
        fix: 'Keep one of them: CacheRedis.create().configure(...).cluster(), or .proxy().',
      });
    }
    this._topology = topology;
    return this;
  }
}

const log = logger.named('leyyo.cache.redis');

/**
 * A cache connection to Redis through node-redis:
 * `CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach()` reads `CACHE_REDIS_*`,
 * `.configure({ url, prefix })` takes the options. Commands fail at once while the connection is
 * down (no offline queue). One server or Sentinel by default; a Redis Cluster with `.cluster()`, a
 * proxy such as Twemproxy with `.proxy()` (`topology`).
 */
export class CacheRedis extends CacheBase<RedisClient | RedisClusterClient, CacheRedisOptions> {
  private readonly _library: RedisClientOptions;
  private _client: RedisClient | undefined;
  private _cluster: RedisClusterClient | undefined;
  // Lost after it was ready: told once, and once again when it is back.
  private _isLost = false;

  /** The setup of a Redis cache. */
  static create(name?: string): CacheRedisSetup {
    const setup: CacheRedisSetup = new CacheRedisSetup(
      name,
      (settings, n, library) => new CacheRedis(n, settings, library, setup.topology),
      CacheRedisConfig,
    );
    return setup;
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheRedisOptions, CacheRedisOptions>,
    library: RedisClientOptions | undefined,
    topology: CacheTopology = 'standalone',
  ) {
    super('redis', name, settings, library, topology);
    this._library = library ?? {};
  }

  /**
   * The node-redis client: the cluster client with `.cluster()`.
   * @throws {DeveloperError} `leyyo.cache.not-open` before `connect`.
   */
  get native(): RedisClient | RedisClusterClient {
    const client = this._cluster ?? this._client;
    if (client === undefined) {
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
    return client;
  }

  /** Whether the client is ready for commands. */
  get isConnected(): boolean {
    return (this._cluster ?? this._client)?.isReady ?? false;
  }

  /**
   * Opens the connection, with the URL of the options (`.native(...)` cannot override it).
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(): Promise<void> {
    if ((this._cluster ?? this._client)?.isOpen === true) {
      return;
    }
    const { url } = this.resolved();
    if (this._library.url !== undefined) {
      log.warn('url of .native(...) is overridden by the options', { cache: this.name });
    }
    if (this.topology === 'cluster') {
      // The URL of the options is the first node; every node takes the rest.
      const defaults: RedisClientOptions = { ...this._library };
      delete defaults.url;
      const cluster = createCluster({
        rootNodes: [{ url }],
        defaults: { ...defaults, disableOfflineQueue: true },
      }) as unknown as RedisClusterClient;
      this._watch(
        cluster,
        () => cluster.isReady,
        () => this._cluster === cluster,
      );
      this._cluster = cluster;
      await cluster.connect();
      return;
    }
    const client = createClient({
      ...this._library,
      url,
      disableOfflineQueue: true,
      // A proxy knows neither HELLO (RESP3) nor CLIENT SETINFO, which node-redis sends when it
      // connects.
      ...(this.topology === 'proxy' ? { RESP: 2 as const, disableClientInfo: true } : {}),
    });
    this._watch(
      client,
      () => client.isReady,
      () => this._client === client,
    );
    this._client = client;
    await client.connect();
  }

  /** Closes the connection. */
  protected async shut(): Promise<void> {
    const client = this._client;
    const cluster = this._cluster;
    this._client = undefined;
    this._cluster = undefined;
    if (client?.isOpen === true) {
      await client.close();
    }
    if (cluster?.isOpen === true) {
      await cluster.close();
    }
  }

  protected async sendPing(): Promise<void> {
    if (this._cluster !== undefined) {
      await this._cluster.sendCommand(undefined, true, ['PING']);
      return;
    }
    await this._one().ping();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return cacheRedisKit.read(await this.native.get(key));
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    // A cluster refuses MGET over several slots; a proxy splits it itself.
    const values =
      this._cluster === undefined
        ? await this._one().mGet([...keys])
        : await Promise.all(keys.map((k) => this.native.get(k)));
    return values.map((v) => cacheRedisKit.read(v));
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    const expiration = { expiration: { type: 'EX', value: ttlSeconds } } as const;
    if (this._cluster !== undefined) {
      const cluster = this._cluster;
      await Promise.all(entries.map(([key, value]) => cluster.set(key, value, expiration)));
      return;
    }
    const multi = this._one().multi();
    for (const [key, value] of entries) {
      multi.set(key, value, expiration);
    }
    // A proxy has no MULTI: the same commands go as a pipeline.
    await multi.exec(this.topology === 'proxy');
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    // One key: the value carries its revision, so a cluster and a proxy run it as well.
    const written = await this.native.eval(cacheRedisKit.setIfNewer, {
      keys: [key],
      arguments: [value, String(revision), String(ttlSeconds)],
    });
    return written === 1;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    await this.native.eval(cacheRedisKit.retire, {
      keys: [key],
      arguments: [String(revision), String(ttlSeconds)],
    });
  }

  /**
   *
   */
  protected override readonly hasScan = true;

  protected override async removeMatching(pattern: string): Promise<number> {
    // A cluster keeps its keys on its masters: each is gone over on its own.
    const cluster = this._cluster;
    const nodes =
      cluster === undefined
        ? [this._one()]
        : await Promise.all(cluster.masters.map((m) => cluster.nodeClient(m)));
    let count = 0;
    for (const node of nodes) {
      for await (const keys of node.scanIterator({ MATCH: pattern, COUNT: SCAN_COUNT })) {
        // One key at a time on a cluster: the keys of one batch may sit in different slots.
        count +=
          cluster !== undefined
            ? (await Promise.all(keys.map((k) => node.unlink(k)))).reduce((a, n) => a + n, 0)
            : keys.length === 0
              ? 0
              : await node.unlink(keys);
      }
    }
    return count;
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    if (this._cluster !== undefined) {
      const cluster = this._cluster;
      const counts = await Promise.all(keys.map((k) => cluster.del(k)));
      return counts.reduce((sum, n) => sum + n, 0);
    }
    return this._one().del([...keys]);
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    if (this._cluster !== undefined) {
      await this._cluster.sAdd(key, [...members]);
      await this._cluster.expire(key, ttlSeconds);
      return;
    }
    await this._one()
      .multi()
      .sAdd(key, [...members])
      .expire(key, ttlSeconds)
      .exec(this.topology === 'proxy');
  }

  protected override async readLinked(link: string): Promise<string | undefined> {
    if (this.topology !== 'standalone') {
      return super.readLinked(link);
    }
    const value = (await this._one().eval(cacheRedisKit.follow, { keys: [link] })) as string | null;
    return cacheRedisKit.read(value);
  }

  protected override async writeLinked(
    target: string,
    links: readonly string[],
    ref: string,
    value: string | undefined,
    ttlSeconds: number,
  ): Promise<void> {
    if (this.topology !== 'standalone') {
      await super.writeLinked(target, links, ref, value, ttlSeconds);
      return;
    }
    await this._one().eval(cacheRedisKit.setLinked, {
      keys: [target, ref, ...links],
      arguments: [String(ttlSeconds), value ?? '', value === undefined ? '0' : '1'],
    });
  }

  protected override async removeMembers(key: string, members: readonly string[]): Promise<void> {
    await this.native.sRem(key, [...members]);
  }

  protected override async removeRefs(
    refs: readonly string[],
    keys: readonly string[],
  ): Promise<void> {
    if (this.topology !== 'standalone') {
      await super.removeRefs(refs, keys);
      return;
    }
    await this._one().eval(cacheRedisKit.purge, {
      keys: [...refs, ...keys],
      arguments: [String(refs.length)],
    });
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.sMembers(key);
  }

  /** The client of one server (or of a proxy); only outside a cluster. */
  private _one(): RedisClient {
    const client = this._client;
    if (client === undefined) {
      return this.native as RedisClient;
    }
    return client;
  }

  /**
   * Tells the loss of a client and its return, once each; every failed try of the reconnect is an
   * `error` event. A first connect that fails throws to the caller instead.
   */
  private _watch(
    client: { on(event: string, listener: (...args: unknown[]) => void): unknown },
    isReady: () => boolean,
    isCurrent: () => boolean,
  ): void {
    let wasReady = false;
    client.on('error', (e: unknown) => {
      if (!wasReady || isReady() || this._isLost || !isCurrent()) {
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
  }
}
