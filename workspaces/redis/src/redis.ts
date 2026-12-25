import { closing, DeveloperError, logger, transportPolicy, type TransportTls } from '@leyyo/core';
import {
  CacheBase,
  CacheTopologySetup,
  CacheUnavailableError,
  cacheRedisKit,
  type CacheErrorClass,
  type CacheSettings,
  type CacheTopology,
} from '@leyyo/cache';
import type {
  createClient,
  RedisClientOptions,
  RedisClusterType,
  RedisFunctions,
  RedisModules,
  RedisScripts,
  TypeMapping,
} from 'redis';
import { redisLibrary } from './redis-library.ts';
import { redisSingleServer, type RedisServerKind, type SingleServerUser } from './single-server.ts';
import { CacheRedisConfig, type CacheRedisOptions } from './config/redis.config.ts';

/** The keys `SCAN` looks at in one step of `deleteByPrefix`. */
const SCAN_COUNT = 500;

/** The first and the longest wait between the tries to replace the client of a lost server. */
const REPLACE_WAIT_MS = 500;
const REPLACE_WAIT_MAX_MS = 5000;

/** node-redis's own limit for opening a socket when `.native(...)` sets none (its default). */
const CONNECT_TIMEOUT_MS = 5000;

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
export class CacheRedisSetup extends CacheTopologySetup<
  CacheRedis,
  CacheRedisOptions,
  CacheRedisOptions,
  RedisClientOptions
> {
  private _singleServer: SingleServerUser | undefined;

  /**
   * The servers are a Redis Cluster: the cluster client of node-redis, the URL as its first node.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  override cluster(): this {
    this._assertNotSingle('cluster');
    return super.cluster();
  }

  /**
   * The servers stand behind a proxy that shares the keys among them (Twemproxy): never `MULTI`,
   * and a command of several keys takes steps.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  override proxy(): this {
    this._assertNotSingle('proxy');
    return super.proxy();
  }

  /**
   * The connection must reach one Redis server: a driver that runs on one server only (search,
   * vector, timeseries, pubsub) sets it on the connection it opens itself. When the server turns
   * out to be a cluster node, a proxy or a sentinel, the open fails with
   * `leyyo.cache.redis.not-single-server`, named after `user`.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` with `.cluster()` or `.proxy()`.
   */
  singleServer(user: SingleServerUser): this {
    if (this.topology !== 'standalone') {
      throw this._repeated(this.topology);
    }
    this._assertNotSingle('single-server');
    this._singleServer = user;
    return this;
  }

  /**
   * Who needs the connection to reach one server, given to `.singleServer(...)`.
   * @internal
   */
  get singleServerUser(): SingleServerUser | undefined {
    return this._singleServer;
  }

  private _assertNotSingle(given: string): void {
    if (this._singleServer !== undefined) {
      throw this._repeated('single-server', given);
    }
  }

  private _repeated(current: string, given = 'single-server'): DeveloperError {
    return new DeveloperError('leyyo.cache.topology-repeated', 'The topology is set once', {
      topology: current,
      given,
      hint: 'A connection has one topology; .cluster(), .proxy() and .singleServer(...) exclude each other.',
      fix: 'Keep one of them: CacheRedis.create().configure(...).cluster(), .proxy(), or .singleServer({ area, name }).',
    });
  }
}

const log = logger.named('leyyo.cache.CacheRedis');

/**
 * A cache connection to Redis through node-redis:
 * `CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach()` reads `CACHE_REDIS_*`,
 * `.configure({ url, prefix })` takes the options. Commands fail at once while the connection is
 * down (no offline queue). One server by default; a Redis Cluster with `.cluster()`, a proxy such
 * as Twemproxy with `.proxy()` (`topology`). It does not follow a failover of Redis Sentinel: that
 * is `CacheIoredis` of `@leyyo/cache-ioredis`.
 */
export class CacheRedis extends CacheBase<RedisClient | RedisClusterClient, CacheRedisOptions> {
  private readonly _library: RedisClientOptions;
  private _client: RedisClient | undefined;
  private _cluster: RedisClusterClient | undefined;
  private readonly _singleServer: SingleServerUser | undefined;
  // Lost after it was ready: told once, and once again when it is back.
  private _isLost = false;
  // A client is being connected to replace one whose command ran out of its time.
  private _isReplacing = false;

  /** The setup of a Redis cache. */
  static create(name?: string): CacheRedisSetup {
    const setup: CacheRedisSetup = new CacheRedisSetup(
      name,
      (settings, n, library) =>
        new CacheRedis(n, settings, library, setup.topology, setup.singleServerUser),
      CacheRedisConfig,
    );
    return setup;
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheRedisOptions, CacheRedisOptions>,
    library: RedisClientOptions | undefined,
    topology: CacheTopology = 'standalone',
    singleServer?: SingleServerUser,
  ) {
    super('redis', name, settings, library, topology);
    this._library = library ?? {};
    this._singleServer = singleServer;
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: CacheRedisOptions): CacheRedisOptions {
    this._checkTransport(values);
    return values;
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
          connection: this.name,
          driver: this.tech,
          hint: 'The client is made when the connection opens: at bootstrap for an eager connection, else on its first command.',
          fix: 'Await connection.connect() before reading .native, read it after a command, or open the connection at start with .configure({ eager: true }) (CACHE_REDIS_EAGER=true); check isConnected when unsure.',
        },
      );
    }
    return client;
  }

  protected override readonly canAbortOpen = true;

  /** Whether the client is ready for commands. */
  get isConnected(): boolean {
    return (this._cluster ?? this._client)?.isReady ?? false;
  }

  /**
   * Opens the connection, with the URL of the options (`.native(...)` cannot override it); loads
   * node-redis on the first open.
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if ((this._cluster ?? this._client)?.isOpen === true) {
      return;
    }
    const { url } = this.resolved();
    this.warnOwned(this._library, ['url']);
    if (this.topology === 'cluster') {
      this._cluster = await this._connectCluster(url, signal);
      return;
    }
    if (this.topology === 'standalone') {
      await this._probe(url, signal);
    }
    const client = await this._connect(url, signal);
    this._client = client;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes over `rediss://` with the certificate verified (`AUTH` sends the password as it is),
   * unless it has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: CacheRedisOptions): void {
    const socket = this._library.socket as
      { readonly tls?: boolean; readonly rejectUnauthorized?: boolean } | undefined;
    const isTls = /^rediss:/i.test(options.url) || socket?.tls === true;
    const tls: TransportTls = !isTls
      ? 'none'
      : socket?.rejectUnauthorized === false
        ? 'unverified'
        : 'verified';
    transportPolicy.check({
      kind: 'redis',
      name: this.name,
      address: options.url,
      tls,
      hasCredentials:
        /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(options.url) ||
        this._library.password !== undefined ||
        this._library.credentialsProvider !== undefined,
      insecure: options.insecure,
      setting:
        'CACHE_REDIS_URL (rediss://; a private CA: .native({ socket: { tls: true, ca } })), or CACHE_REDIS_INSECURE_REASON',
    });
  }

  /**
   * Creates and connects a client of one server (or of a proxy), within the connect timeout of
   * the socket plus the command timeout; a client that does not get ready by then is destroyed.
   */
  private async _connect(url: string, signal?: AbortSignal): Promise<RedisClient> {
    const { createClient } = await redisLibrary.load();
    signal?.throwIfAborted();
    const client = createClient({
      ...this._library,
      ...this._commandOptions(),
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
    try {
      await this._withConnectSignal(signal, () =>
        this.timed('connect', () => this._openSocket(client, signal), this._connectTimeoutMs()),
      );
    } catch (e) {
      if (client.isOpen) {
        client.destroy();
      }
      throw e;
    }
    return client;
  }

  /**
   * Creates and connects a cluster client within the connect timeout; one that does not get ready
   * by then is destroyed. The URL of the options is the first node; every node takes the rest.
   */
  private async _connectCluster(url: string, signal?: AbortSignal): Promise<RedisClusterClient> {
    const defaults: RedisClientOptions = { ...this._library };
    delete defaults.url;
    const { createCluster } = await redisLibrary.load();
    signal?.throwIfAborted();
    const cluster = createCluster({
      rootNodes: [{ url }],
      defaults: { ...defaults, ...this._commandOptions(), disableOfflineQueue: true },
    }) as unknown as RedisClusterClient;
    this._watch(
      cluster,
      () => cluster.isReady,
      () => this._cluster === cluster,
    );
    try {
      await this._withConnectSignal(signal, () =>
        this.timed('connect', () => cluster.connect(), this._connectTimeoutMs()),
      );
    } catch (e) {
      if (cluster.isOpen) {
        cluster.destroy();
      }
      throw e;
    }
    return cluster;
  }

  /** A TCP connect or reconnect that arrives after cancellation can still have a socket to destroy. */
  private async _openSocket(client: RedisClient, signal: AbortSignal | undefined): Promise<void> {
    if (signal === undefined) {
      await client.connect();
      return;
    }
    const guard = (): void => {
      if (signal.aborted) {
        client.destroy();
      }
    };
    client.on('connect', guard);
    try {
      await client.connect();
    } finally {
      client.off('connect', guard);
    }
  }

  /** Aborts the await so the caller can destroy the client or probe immediately. */
  private async _withConnectSignal<T>(
    signal: AbortSignal | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    if (signal === undefined) {
      return work();
    }
    signal.throwIfAborted();
    const aborted = Promise.withResolvers<never>();
    const onAbort = (): void => {
      const reason: unknown = signal.reason;
      aborted.reject(
        reason instanceof Error
          ? reason
          : new CacheUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const pending = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work();
      });
      return await Promise.race([aborted.promise, pending]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * node-redis's own command timeout set to `commandTimeoutMs`: it covers only the wait before a
   * command is written; the wait for the answer is bounded by `timed` of the base class.
   */
  private _commandOptions(): Pick<RedisClientOptions, 'commandOptions'> {
    const timeout = this.commandTimeoutMs;
    return timeout > 0 ? { commandOptions: { ...this._library.commandOptions, timeout } } : {};
  }

  /** The bound of a connect: the socket's connect timeout and one command (the handshake). */
  private _connectTimeoutMs(): number {
    const command = this.commandTimeoutMs;
    if (command <= 0) {
      return 0;
    }
    const socket = this._library.socket as { connectTimeout?: number } | undefined;
    return (socket?.connectTimeout ?? CONNECT_TIMEOUT_MS) + command;
  }

  /**
   * A command ran out of its time. node-redis waits for an answer as long as the socket lives, and
   * a socket to a server lost without a reset lives until the system gives up (about 15 minutes),
   * so every later command would wait for its timeout too. The client of one server (or of a
   * proxy, or the cluster client, whose node sockets wait the same way) is replaced: a new one is
   * connected first, then swapped in (`_replace`).
   */
  protected override commandTimedOut(op: string): void {
    if (op === 'connect' || op === 'probe' || op === 'close' || this._isReplacing) {
      return;
    }
    const isCluster = this._cluster !== undefined;
    const old = this._cluster ?? this._client;
    if (old === undefined) {
      return;
    }
    this._isReplacing = true;
    log.warn('a cache command ran out of its time; the connection is replaced', {
      cache: this.name,
      op,
    });
    void this._replace(old, isCluster).finally(() => {
      this._isReplacing = false;
    });
  }

  /**
   * Connects a new client and swaps it in for `old`. When the server takes no new connection either,
   * it is lost, not slow: `old` is destroyed, so commands fail at once as unavailable instead of
   * each waiting for its timeout, and the connect is tried again until it works or the connection
   * is closed.
   */
  private async _replace(old: RedisClient | RedisClusterClient, isCluster: boolean): Promise<void> {
    const isCurrent = (): boolean => (this._cluster ?? this._client) === old;
    const { url } = this.resolved();
    for (let waitMs = REPLACE_WAIT_MS; ; waitMs = Math.min(waitMs * 2, REPLACE_WAIT_MAX_MS)) {
      try {
        const client = await (isCluster ? this._connectCluster(url) : this._connect(url));
        if (!isCurrent()) {
          // Closed or replaced meanwhile.
          client.destroy();
          return;
        }
        if (isCluster) {
          this._cluster = client as RedisClusterClient;
        } else {
          this._client = client as RedisClient;
        }
        this._retireClient(old);
        return;
      } catch (e) {
        if (!isCurrent()) {
          return;
        }
        if (old.isOpen) {
          log.warn(
            'the cache connection could not be replaced; its commands fail until the server is back',
            e instanceof Error ? e : undefined,
            { cache: this.name },
          );
          old.destroy();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs).unref());
      if (!isCurrent()) {
        return;
      }
    }
  }

  /** Closes a client that was replaced, and destroys it once its commands ran out of their time. */
  private _retireClient(old: RedisClient | RedisClusterClient): void {
    if (!old.isOpen) {
      return;
    }
    void closing.quietly(() => old.close(), {
      area: 'cache',
      tech: 'redis',
      what: 'replaced client',
    });
    // A close only drains: `isOpen` is false at once while the socket waits for answers a lost
    // server never sends, so the old client is destroyed whatever it says (destroy is idempotent).
    setTimeout(() => {
      old.destroy();
    }, this.closeTimeoutMs).unref();
  }

  protected override isCommandTimeout(e: unknown): boolean {
    // Loaded: a client exists only after the load.
    const library = redisLibrary.loaded;
    return library !== undefined && e instanceof library.TimeoutError;
  }

  /**
   * An error reply of the server (`ErrorReply`; a transaction's `MultiErrorReply` by its first
   * failed reply) is a limit or a refused command, never a lost connection; every other error of
   * node-redis (a closed client, a socket error) is left to `CacheUnavailableError`.
   */
  protected override errorClassOf(e: unknown): CacheErrorClass | undefined {
    // Loaded: a client exists only after the load.
    const library = redisLibrary.loaded;
    if (library === undefined || !(e instanceof library.ErrorReply)) {
      return undefined;
    }
    const failed = e instanceof library.MultiErrorReply ? e.errors().next().value : undefined;
    return cacheRedisKit.replyClassOf((failed ?? e).message);
  }

  /**
   * Asks the server what it is before a connection set up as one server opens. node-redis opens
   * with `HELLO` (RESP3) and `CLIENT SETINFO`; a proxy such as Twemproxy closes the socket on
   * them and node-redis reconnects forever, so the start would hang instead of failing. The probe
   * talks RESP2 without client info and does not reconnect, so it reaches a single server, a
   * cluster node and a proxy alike, once. A failure of the network comes out as it is.
   * @throws {DeveloperError} `leyyo.cache.redis.not-single-server` with `.singleServer(...)`,
   * `leyyo.cache.redis.wrong-topology` otherwise, when the server is a cluster node, a proxy or a
   * sentinel.
   */
  private async _probe(url: string, signal?: AbortSignal): Promise<void> {
    const { createClient } = await redisLibrary.load();
    signal?.throwIfAborted();
    const probe = createClient({
      ...this._library,
      url,
      RESP: 2,
      disableClientInfo: true,
      disableOfflineQueue: true,
      socket: { ...this._library.socket, reconnectStrategy: false },
    });
    // Its errors come out of connect and the commands; the events are not needed.
    probe.on('error', () => undefined);
    let kind: RedisServerKind;
    try {
      kind = await this._withConnectSignal(signal, async () => {
        await this.timed('probe', () => this._openSocket(probe, signal), this._connectTimeoutMs());
        signal?.throwIfAborted();
        return this.timed('probe', () => redisSingleServer.kindOf(probe));
      });
    } finally {
      if (probe.isOpen) {
        probe.destroy();
      }
    }
    if (kind === 'single') {
      return;
    }
    if (this._singleServer !== undefined) {
      throw redisSingleServer.errorOf(this._singleServer, kind);
    }
    throw new DeveloperError(
      'leyyo.cache.redis.wrong-topology',
      `The cache connection "${this.name}" is set up as one server, but its server is ${kind === 'cluster' ? 'a Redis Cluster node' : kind === 'proxy' ? 'a proxy' : 'a Redis Sentinel'}`,
      {
        connection: this.name,
        driver: this.tech,
        server: kind,
        hint:
          kind === 'sentinel'
            ? 'A sentinel keeps no keys, it only names the primary, and this driver does not ask it: a connection to the primary itself would refuse every write after a failover.'
            : 'A connection set up as one server sends commands a cluster answers with MOVED and a proxy does not take, so it would fail later, far from its setup.',
        fix:
          kind === 'sentinel'
            ? "Use CacheIoredis of @leyyo/cache-ioredis for Redis Sentinel: .native({ sentinels: [{ host, port }], name: 'mymaster' })."
            : `Say what the server is: CacheRedis.create(...).configure(...).${kind}(), or point the connection at a single Redis server.`,
      },
    );
  }

  /** Closes the connection. */
  protected async shut(): Promise<void> {
    const client = this._client;
    const cluster = this._cluster;
    this._client = undefined;
    this._cluster = undefined;
    if (client?.isOpen === true) {
      await this._close(client);
    }
    if (cluster?.isOpen === true) {
      await this._close(cluster);
    }
  }

  /**
   * Closes a client: node-redis waits for the answers of the commands it still holds, which a lost
   * server never sends, so after the close bound (the command timeout, or its default when that is
   * off) the client is destroyed instead.
   */
  private async _close(client: RedisClient | RedisClusterClient): Promise<void> {
    try {
      await this.timed('close', () => client.close(), this.closeTimeoutMs);
    } catch {
      // `close()` turned `isOpen` false at once while its socket still drains: destroy is
      // idempotent and ends that socket and the commands it holds.
      client.destroy();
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

  protected async writeIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    // One key: a cluster and a proxy run it as well. `null` when the key exists.
    const written = await this.native.set(key, value, {
      expiration: { type: 'EX', value: ttlSeconds },
      condition: 'NX',
    });
    return written === 'OK';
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

  protected async removeIfEqual(key: string, value: string): Promise<boolean> {
    // One key: a cluster and a proxy run it as well.
    const removed = await this.native.eval(cacheRedisKit.deleteIfEqual, {
      keys: [key],
      arguments: [value],
    });
    return removed === 1;
  }

  /** The driver can find keys by a pattern (`SCAN`). */
  protected override readonly hasScan = true;

  protected override async removeMatching(pattern: string): Promise<number> {
    // A cluster keeps its keys on its masters: each is gone over on its own.
    const cluster = this._cluster;
    const nodes =
      cluster === undefined
        ? [this._one()]
        : await Promise.all(cluster.masters.map((m) => cluster.nodeClient(m)));
    let count = 0;
    // A sweep takes as long as the keys need; each of its steps is bounded on its own.
    const op = 'deleteByPrefix';
    for (const node of nodes) {
      const steps = node.scanIterator({ MATCH: pattern, COUNT: SCAN_COUNT });
      for (;;) {
        const step = await this.timed(op, () => steps.next());
        if (step.done === true) {
          break;
        }
        const keys = step.value;
        // One key at a time on a cluster: the keys of one batch may sit in different slots.
        count +=
          cluster !== undefined
            ? (await this.timed(op, () => Promise.all(keys.map((k) => node.unlink(k))))).reduce(
                (a, n) => a + n,
                0,
              )
            : keys.length === 0
              ? 0
              : await this.timed(op, () => node.unlink(keys));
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
    revision?: number,
  ): Promise<boolean> {
    if (this.topology !== 'standalone') {
      return super.writeLinked(target, links, ref, value, ttlSeconds, revision);
    }
    const written = await this._one().eval(cacheRedisKit.setLinked, {
      keys: [target, ref, ...links],
      arguments: [
        String(ttlSeconds),
        value ?? '',
        value === undefined ? '0' : '1',
        revision === undefined ? '' : String(revision),
      ],
    });
    return written === 1;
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
    let hasBeenReady = false;
    client.on('error', (e: unknown) => {
      if (!hasBeenReady || isReady() || this._isLost || !isCurrent()) {
        return;
      }
      this._isLost = true;
      log.warn('cache connection lost, reconnecting', e instanceof Error ? e : undefined, {
        cache: this.name,
      });
    });
    client.on('ready', () => {
      hasBeenReady = true;
      if (this._isLost) {
        this._isLost = false;
        log.info('cache connection is back', { cache: this.name });
      }
    });
  }
}
