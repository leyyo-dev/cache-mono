import { DeveloperError, logger, transportPolicy, type TransportTls } from '@leyyo/core';
import {
  CacheBase,
  CacheTopologySetup,
  cacheRedisKit,
  type CacheErrorClass,
  type CacheSettings,
  type CacheTopology,
} from '@leyyo/cache';
import type * as Ioredis from 'ioredis';
import type { Cluster, Redis, RedisOptions } from 'ioredis';
import { ioredisLibrary } from './ioredis-library.ts';
import { IoredisSentinel } from './ioredis-sentinel.ts';
import { CacheIoredisConfig, type CacheIoredisOptions } from './config/ioredis.config.ts';

/** The keys `SCAN` looks at in one step of `deleteByPrefix`. */
const SCAN_COUNT = 500;

/**
 * The setup of `CacheIoredis`: `.configure(...)`, `.native(...)` with the options of ioredis
 * (Leyyo sets `lazyConnect`, `enableOfflineQueue` and `keyPrefix`; given ones are ignored with a
 * warning), `.attach()`.
 */
export class CacheIoredisSetup extends CacheTopologySetup<
  CacheIoredis,
  CacheIoredisOptions,
  CacheIoredisOptions,
  RedisOptions
> {}

// Options Leyyo owns: the prefix comes from `.cache(...)`, the connection opens with the lifecycle
// and commands fail at once while it is down.
const OWNED = ['lazyConnect', 'enableOfflineQueue', 'keyPrefix'] as const;

// Options of a node that the cluster client sets itself.
const CLUSTER_OWNED: readonly string[] = [
  'host',
  'port',
  'path',
  'enableOfflineQueue',
  'retryStrategy',
  'readOnly',
  'sentinels',
];

const log = logger.named('leyyo.cache.CacheIoredis');

/** ioredis's own limit for opening a socket when `.native(...)` sets none (its default). */
const CONNECT_TIMEOUT_MS = 10000;

/**
 * A cache connection to Redis through ioredis:
 * `CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach()` reads `CACHE_IOREDIS_*`,
 * `.configure({ url, prefix })` takes the options. Commands fail at once while the connection is down (no
 * offline queue); ioredis reconnects on its own. One server by default, or a primary with Redis
 * Sentinel (`sentinels` and `name` in `.native(...)`), whose failover the connection follows; a Redis
 * Cluster with `.cluster()`, a proxy such as Twemproxy with `.proxy()` (`topology`).
 */
export class CacheIoredis extends CacheBase<Redis | Cluster, CacheIoredisOptions> {
  private readonly _library: RedisOptions;
  /** The Redis Sentinel setup of `.native(...)`; a cluster finds its nodes itself. */
  private readonly _sentinel: IoredisSentinel | undefined;
  private _client: Redis | Cluster | undefined;
  // Lost after it was ready: told once, and once again when it is back.
  private _isLost = false;

  /** The setup of an ioredis cache. */
  static create(name?: string): CacheIoredisSetup {
    const setup: CacheIoredisSetup = new CacheIoredisSetup(
      name,
      (settings, n, library) => new CacheIoredis(n, settings, library, setup.topology),
      CacheIoredisConfig,
    );
    return setup;
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheIoredisOptions, CacheIoredisOptions>,
    library: RedisOptions | undefined,
    topology: CacheTopology = 'standalone',
  ) {
    super('ioredis', name, settings, library, topology);
    this._library = library ?? {};
    this._sentinel =
      topology === 'cluster' ? undefined : IoredisSentinel.of(this.name, this._library);
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: CacheIoredisOptions): CacheIoredisOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * The ioredis client: a `Cluster` with `.cluster()`.
   * @throws {DeveloperError} `leyyo.cache.not-open` before `connect`.
   */
  get native(): Redis | Cluster {
    if (this._client === undefined) {
      throw new DeveloperError(
        'leyyo.cache.not-open',
        'The ioredis client exists once the connection is opened',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client is made when the connection opens: at bootstrap for an eager connection, else on its first command.',
          fix: 'Await connection.connect() before reading .native, read it after a command, or open the connection at start with .configure({ eager: true }) (CACHE_IOREDIS_EAGER=true); check isConnected when unsure.',
        },
      );
    }
    return this._client;
  }

  /** Whether the connection is open and ready. */
  get isConnected(): boolean {
    return this._client?.status === 'ready';
  }

  protected override readonly canAbortOpen = true;

  /**
   * Opens the connection with the URL of the options; loads ioredis on the first open.
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   */
  protected async open(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this._client !== undefined) {
      return;
    }
    const resolved = this.resolved();
    const { url } = resolved;
    // ioredis types `replyMapping` without `undefined`, so it is passed only when given.
    const { replyMapping, ...options } = this._library;
    const timeouts = this._timeouts();
    let hasBeenReady = false;
    let refused: DeveloperError | undefined;
    const sentinel = this._sentinel?.openOptions({
      options: resolved,
      commandTimeoutMs: this.commandTimeoutMs,
      onRefused: (e) => {
        if (!hasBeenReady) {
          refused = e;
          client.disconnect();
        } else if (refused === undefined) {
          // A failover to a server the policy refuses: ioredis asks the sentinels again and again.
          refused = e;
          log.error('the sentinels name a server the connection may not use', e, {
            cache: this.name,
          });
        }
      },
    });
    this.warnOwned(options, [
      ...OWNED,
      ...Object.keys(timeouts),
      ...(sentinel?.updateSentinels === false && options.updateSentinels === true
        ? ['updateSentinels']
        : []),
    ]);
    const own = {
      ...options,
      ...sentinel,
      ...(replyMapping === undefined ? {} : { replyMapping }),
      ...timeouts,
      lazyConnect: true,
      enableOfflineQueue: false,
      keyPrefix: '',
      // A proxy knows neither HELLO (RESP3), INFO (the ready check) nor CLIENT SETINFO.
      ...(this.topology === 'proxy'
        ? { protocol: 2 as const, enableReadyCheck: false, disableClientInfo: true }
        : {}),
    };
    // Loaded on the first open: an application whose connection never opens never loads it.
    const library = await ioredisLibrary.load();
    signal?.throwIfAborted();
    if (this.topology === 'standalone') {
      await this._probe(resolved, options, signal);
      signal?.throwIfAborted();
    }
    const client: Redis | Cluster =
      this.topology === 'cluster' ? this._cluster(library, url, own) : new library.Redis(url, own);
    // Every failed try of the reconnect is an `error` event; only the loss and the return are
    // told. A first connect that fails throws to the caller instead.
    const lost = (e?: unknown): void => {
      if (hasBeenReady && client.status !== 'ready' && !this._isLost && this._client === client) {
        this._isLost = true;
        log.warn('cache connection lost, reconnecting', e instanceof Error ? e : undefined, {
          cache: this.name,
        });
      }
    };
    client.on('error', lost);
    if (sentinel !== undefined) {
      // A primary left because of a failover ends the connection without an error.
      client.on('reconnecting', () => {
        lost();
      });
    }
    client.on('ready', () => {
      hasBeenReady = true;
      refused = undefined;
      if (this._isLost) {
        this._isLost = false;
        log.info('cache connection is back', { cache: this.name });
      }
    });
    this._client = client;
    const disconnect = (): void => {
      client.disconnect();
    };
    signal?.addEventListener('abort', disconnect, { once: true });
    try {
      signal?.throwIfAborted();
      await this.timed('connect', () => client.connect(), this._connectTimeoutMs());
      signal?.throwIfAborted();
    } catch (e) {
      this._client = undefined;
      client.disconnect();
      signal?.throwIfAborted();
      throw refused ?? e;
    } finally {
      signal?.removeEventListener('abort', disconnect);
    }
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes over `rediss://` (or `tls` of `.native(...)`) with the certificate verified (`AUTH` sends
   * the password as it is), unless it has an exception (`insecure`). With Redis Sentinel the
   * sentinels are reported and the servers they name, not the URL (`IoredisSentinel`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: CacheIoredisOptions): void {
    if (this._sentinel !== undefined) {
      this._sentinel.checkTransport(options);
      return;
    }
    const own = this._library.tls;
    const isTls = /^rediss:/i.test(options.url) || own !== undefined;
    const tls: TransportTls = !isTls
      ? 'none'
      : own?.rejectUnauthorized === false
        ? 'unverified'
        : 'verified';
    transportPolicy.check({
      kind: 'redis',
      name: this.name,
      address: options.url,
      tls,
      hasCredentials:
        /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(options.url) ||
        this._library.password !== undefined,
      insecure: options.insecure,
      setting:
        'CACHE_IOREDIS_URL (rediss://; a private CA: .native({ tls: { ca } })), or CACHE_IOREDIS_INSECURE_REASON',
    });
  }

  /**
   * The command timeout of ioredis (`commandTimeout`, from when a command is sent) and its socket
   * timeout (`socketTimeout`: a socket that holds commands and gets no data for that long is
   * destroyed and ioredis connects again), both `commandTimeoutMs`; none when it is `0`. A server
   * lost without a reset would otherwise hold every command until the system gives up on the
   * socket (about 15 minutes).
   */
  private _timeouts(): Pick<RedisOptions, 'commandTimeout' | 'socketTimeout'> {
    const timeout = this.commandTimeoutMs;
    return timeout > 0 ? { commandTimeout: timeout, socketTimeout: timeout } : {};
  }

  /** The bound of a connect: ioredis's connect timeout and the ready check (one command). */
  private _connectTimeoutMs(): number {
    const command = this.commandTimeoutMs;
    return command <= 0 ? 0 : (this._library.connectTimeout ?? CONNECT_TIMEOUT_MS) + command;
  }

  protected override isCommandTimeout(e: unknown): boolean {
    return e instanceof Error && e.message === 'Command timed out';
  }

  /**
   * An error reply of the server (`ReplyError`; a discarded transaction by the reply that made it
   * fail) is a limit or a refused command, never a lost connection; every other error of ioredis
   * (a closed connection, a socket error, its retries given up) is left to `CacheUnavailableError`.
   */
  protected override errorClassOf(e: unknown): CacheErrorClass | undefined {
    if (!(e instanceof Error) || e.name !== 'ReplyError') {
      return undefined;
    }
    const previous = (e as { previousErrors?: unknown }).previousErrors;
    const first = Array.isArray(previous) ? (previous[0] as unknown) : undefined;
    return cacheRedisKit.replyClassOf(first instanceof Error ? first.message : e.message);
  }

  /**
   * Asks the server what it is before a connection set up as one server opens. ioredis opens with
   * a ready check (`INFO`) and `CLIENT SETINFO`; a proxy such as Twemproxy closes the socket on
   * them and ioredis reconnects forever, and a cluster node answers the keys of other shards with
   * `MOVED`. The probe talks RESP2 without the ready check and client info, does not reconnect,
   * and sends `PING`, then `INFO cluster`: a server that answers the ping and refuses INFO (an
   * error, or a closed connection) is a proxy, one with `cluster_enabled:1` a cluster node; one that
   * says nothing of a cluster is asked for `INFO server`, which tells a sentinel, a server without
   * keys whose own address was given instead of `sentinels`. A user
   * whose ACL denies INFO is not checked. A failure of the ping is the network's and comes out as
   * it is.
   * @throws {DeveloperError} `leyyo.cache.ioredis.wrong-topology` for a cluster node, a proxy or a
   * sentinel.
   */
  private async _probe(
    resolved: CacheIoredisOptions,
    options: Omit<RedisOptions, 'replyMapping'>,
    signal?: AbortSignal,
  ): Promise<void> {
    const { Redis } = await ioredisLibrary.load();
    signal?.throwIfAborted();
    let refused: DeveloperError | undefined;
    const probe = new Redis(resolved.url, {
      ...options,
      ...this._sentinel?.openOptions({
        options: resolved,
        commandTimeoutMs: this.commandTimeoutMs,
        onRefused: (e) => {
          refused = e;
          probe.disconnect();
        },
      }),
      failoverDetector: false,
      lazyConnect: true,
      enableOfflineQueue: false,
      keyPrefix: '',
      protocol: 2,
      enableReadyCheck: false,
      disableClientInfo: true,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
    });
    // Its errors come out of connect and the commands; the events are not needed.
    probe.on('error', () => undefined);
    const disconnect = (): void => {
      probe.disconnect();
    };
    signal?.addEventListener('abort', disconnect, { once: true });
    let kind: 'single' | 'cluster' | 'proxy' | 'sentinel';
    try {
      signal?.throwIfAborted();
      await this.timed('probe', () => probe.connect(), this._connectTimeoutMs());
      signal?.throwIfAborted();
      await this.timed('probe', () => probe.ping());
      signal?.throwIfAborted();
      try {
        const info = await this.timed('probe', () => probe.info('cluster'));
        const mode = /^cluster_enabled:(\d)/m.exec(info)?.[1];
        kind =
          mode === '1'
            ? 'cluster'
            : mode === undefined &&
                /^redis_mode:sentinel\s*$/m.test(
                  await this.timed('probe', () => probe.info('server')),
                )
              ? 'sentinel'
              : 'single';
      } catch (e) {
        const name = e instanceof Error ? e.name : '';
        const message = e instanceof Error ? e.message : '';
        if (name === 'ReplyError' && message.startsWith('NOPERM')) {
          kind = 'single';
        } else if (name === 'ReplyError' || message === 'Connection is closed.') {
          kind = 'proxy';
        } else {
          throw e;
        }
      }
    } catch (e) {
      signal?.throwIfAborted();
      throw refused ?? e;
    } finally {
      signal?.removeEventListener('abort', disconnect);
      probe.disconnect();
    }
    signal?.throwIfAborted();
    if (kind === 'single') {
      return;
    }
    throw new DeveloperError(
      'leyyo.cache.ioredis.wrong-topology',
      `The cache connection "${this.name}" is set up as one server, but its server is ${kind === 'cluster' ? 'a Redis Cluster node' : kind === 'proxy' ? 'a proxy' : 'a Redis Sentinel'}`,
      {
        connection: this.name,
        driver: this.tech,
        server: kind,
        hint:
          kind === 'sentinel'
            ? 'A sentinel keeps no keys, it only names the primary: every command of the cache would fail there.'
            : 'A connection set up as one server sends commands a cluster answers with MOVED and a proxy does not take, so it would fail later, far from its setup.',
        fix:
          kind === 'sentinel'
            ? "Give the sentinels to ioredis, .native({ sentinels: [{ host, port }], name: 'mymaster' }), and keep the user and the password of the Redis servers in the URL."
            : `Say what the server is: CacheIoredis.create(...).configure(...).${kind}(), or point the connection at a single Redis server.`,
      },
    );
  }

  /** Closes the connection. */
  protected async shut(): Promise<void> {
    const client = this._client;
    this._client = undefined;
    if (client === undefined) {
      return;
    }
    // A proxy knows no QUIT: the connection is just closed there.
    if (client.status !== 'ready' || this.topology === 'proxy') {
      client.disconnect();
      return;
    }
    // QUIT waits for the answers of the commands the client still holds, which a lost server
    // never sends: after the close bound (the command timeout, or its default when that is off)
    // the connection is dropped instead, so a close never hangs.
    try {
      await this.timed('close', () => client.quit(), this.closeTimeoutMs);
    } catch {
      client.disconnect();
      return;
    }
    // ioredis leaves its connections to the sentinels (`failoverDetector`) open after QUIT.
    if (this._sentinel !== undefined) {
      client.disconnect();
    }
  }

  protected async sendPing(): Promise<void> {
    await this.native.ping();
  }

  protected async readOne(key: string): Promise<string | undefined> {
    return cacheRedisKit.read(await this.native.get(key));
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    // A cluster refuses MGET over several slots; a proxy splits it itself.
    const values =
      this.topology === 'cluster'
        ? await Promise.all(keys.map((k) => this.native.get(k)))
        : await this.native.mget([...keys]);
    return values.map((v) => cacheRedisKit.read(v));
  }

  protected async writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    if (this.topology === 'cluster') {
      await Promise.all(
        entries.map(([key, value]) => this.native.set(key, value, 'EX', ttlSeconds)),
      );
      return;
    }
    // A proxy has no MULTI; a pipeline sends the same commands without it.
    const batch = this.topology === 'proxy' ? this.native.pipeline() : this.native.multi();
    for (const [key, value] of entries) {
      batch.set(key, value, 'EX', ttlSeconds);
    }
    this._results(await batch.exec());
  }

  protected async writeIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    // One key: a cluster and a proxy run it as well. `null` when the key exists.
    return (await this.native.set(key, value, 'EX', ttlSeconds, 'NX')) === 'OK';
  }

  protected async writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    // One key: the value carries its revision, so a cluster and a proxy run it as well.
    const written = await this.native.eval(
      cacheRedisKit.setIfNewer,
      1,
      key,
      value,
      String(revision),
      String(ttlSeconds),
    );
    return written === 1;
  }

  protected async writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    await this.native.eval(cacheRedisKit.retire, 1, key, String(revision), String(ttlSeconds));
  }

  protected async removeIfEqual(key: string, value: string): Promise<boolean> {
    // One key: a cluster and a proxy run it as well.
    return (await this.native.eval(cacheRedisKit.deleteIfEqual, 1, key, value)) === 1;
  }

  /** The driver can find keys by a pattern (`SCAN`). */
  protected override readonly hasScan = true;

  protected override async removeMatching(pattern: string): Promise<number> {
    // A cluster keeps its keys on its masters: each is gone over on its own.
    const { Cluster } = await ioredisLibrary.load();
    const nodes = this.native instanceof Cluster ? this.native.nodes('master') : [this.native];
    let count = 0;
    for (const node of nodes) {
      for await (const keys of node.scanStream({ match: pattern, count: SCAN_COUNT })) {
        const found = keys as string[];
        // One key at a time on a cluster: the keys of one batch may sit in different slots.
        count +=
          this.topology === 'cluster'
            ? (await Promise.all(found.map((k) => node.unlink(k)))).reduce((a, n) => a + n, 0)
            : found.length === 0
              ? 0
              : await node.unlink(...found);
      }
    }
    return count;
  }

  protected async remove(keys: readonly string[]): Promise<number> {
    if (this.topology === 'cluster') {
      const counts = await Promise.all(keys.map((k) => this.native.del(k)));
      return counts.reduce((sum, n) => sum + n, 0);
    }
    return this.native.del(...keys);
  }

  protected async addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void> {
    const batch = this.topology === 'standalone' ? this.native.multi() : this.native.pipeline();
    this._results(
      await batch
        .sadd(key, ...members)
        .expire(key, ttlSeconds)
        .exec(),
    );
  }

  protected override async readLinked(link: string): Promise<string | undefined> {
    if (this.topology !== 'standalone') {
      return super.readLinked(link);
    }
    return cacheRedisKit.read(
      (await this.native.eval(cacheRedisKit.follow, 1, link)) as string | null,
    );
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
    const written = await this.native.eval(
      cacheRedisKit.setLinked,
      links.length + 2,
      target,
      ref,
      ...links,
      String(ttlSeconds),
      value ?? '',
      value === undefined ? '0' : '1',
      revision === undefined ? '' : String(revision),
    );
    return written === 1;
  }

  protected override async removeMembers(key: string, members: readonly string[]): Promise<void> {
    await this.native.srem(key, ...members);
  }

  protected override async removeRefs(
    refs: readonly string[],
    keys: readonly string[],
  ): Promise<void> {
    if (this.topology !== 'standalone') {
      await super.removeRefs(refs, keys);
      return;
    }
    await this.native.eval(
      cacheRedisKit.purge,
      refs.length + keys.length,
      ...refs,
      ...keys,
      String(refs.length),
    );
  }

  protected async readMembers(key: string): Promise<string[]> {
    return this.native.smembers(key);
  }

  /** The cluster client, with the URL as its first node and its credentials for every node. */
  private _cluster(library: typeof Ioredis, url: string, options: RedisOptions): Cluster {
    const parsed = new URL(url);
    const auth = {
      ...(parsed.username === '' ? {} : { username: decodeURIComponent(parsed.username) }),
      ...(parsed.password === '' ? {} : { password: decodeURIComponent(parsed.password) }),
      ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    };
    return new library.Cluster([{ host: parsed.hostname, port: Number(parsed.port || 6379) }], {
      lazyConnect: true,
      enableOfflineQueue: false,
      keyPrefix: '',
      // The options of every node; those of the cluster itself (its nodes, its retries) are left
      // out, as the cluster client wants.
      redisOptions: Object.fromEntries(
        Object.entries({ ...options, ...auth }).filter(([k]) => !CLUSTER_OWNED.includes(k)),
      ),
    });
  }

  /** The replies of a transaction; ioredis answers each command with `[error, reply]`. */
  private _results(replies: [Error | null, unknown][] | null): unknown[] {
    if (replies === null) {
      throw new DeveloperError(
        'leyyo.cache.ioredis.transaction-aborted',
        'A transaction without WATCH was aborted',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'ioredis aborts only a transaction under WATCH; the cache never watches, so an application cannot cause this.',
          fix: 'This is a bug of leyyo; report it with the stack.',
        },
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
