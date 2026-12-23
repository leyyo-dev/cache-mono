import {
  connections,
  type ConnectionSpec,
  Injectable,
  logger,
  type Connection,
  healthChecks,
  type HookCall,
  OnBootstrap,
  OnReady,
  OnShutdown,
  OnVerify,
  timeLimits,
} from '@leyyo/core';
import { cacheAttachWatch } from './attach-watch.ts';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import type { CacheBase } from './base.ts';
import { cache } from './pool.ts';

// The pool with the methods the package uses itself.
const log = logger.named('leyyo.cache.CacheHost');
const DEFAULT_SHUTDOWN_MS = 10_000;

/**
 * Puts the cache connections into the lifecycle: an eager connection opens at bootstrap, any other
 * on its first command; all close at shutdown.
 * Every connection gets a non-critical health check, `cache-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `cacheMetrics` measures the requests; they run once the application has
 * plugged a health and metrics package into the core. A connection attached after `connect` ran
 * (inside a bootstrap hook that runs after it, or while the application runs) joins the same way
 * as it is attached. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class CacheHost {
  /** The starts of the connections attached after `connect`, not waited for yet. */
  private _late: Promise<unknown>[] = [];
  /** Whether the start still waits for the late ones (`connectLate` at `verify` has not run). */
  private _isStarting = true;

  /**
   * Attaches the setups left without `.attach()`, reads the config of every attached connection
   * (a wrong config stops the start, opened or not), then opens the eager ones
   * (`.configure({ eager: true })`, `CACHE_<DRIVER>_EAGER`, `CACHE_EAGER`, the memory cache by
   * default). Any other opens on its first command (its driver loads its library then), and its
   * health check is `UP` (idle) until then. A required connection that fails stops the start, an
   * optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    cache.$leyyo.verify();
    const list = cache.list();
    // From here on a connection joins as it is attached (record-39).
    this._late = [];
    this._isStarting = true;
    cacheAttachWatch.watch((c) => {
      this._startLate(c);
    });
    // Read and checked at start, also for a connection that opens later.
    list.forEach((c) => c.$leyyo.options());
    const specs = list.map((c) => this._specOf(c));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /**
   * Waits for the connections attached after `connect` (inside a bootstrap or a ready hook): the
   * config of each was read as it was attached, and an eager one opens then. A wrong config or an
   * eager required connection that cannot open stops the start here, as in `connect`. Runs at
   * `ready` and again at `verify`, after every ready hook; one attached later still opens on its
   * first command (an eager one at once, its failure logged as an error).
   * @throws {ConfigLoadError} and the errors of an eager connection's open.
   */
  @OnReady()
  @OnVerify()
  async connectLate(call?: HookCall): Promise<void> {
    try {
      while (this._late.length > 0) {
        const batch = this._late;
        this._late = [];
        const failed = (await Promise.allSettled(batch)).find((r) => r.status === 'rejected');
        if (failed !== undefined) {
          throw failed.reason;
        }
      }
    } finally {
      if (call?.stage !== 'ready') {
        this._isStarting = false;
      }
    }
  }

  /**
   * Brings a connection attached after `connect` into the lifecycle: known to `connections` at
   * once, so its first command opens it; its config read and an eager one opened in the
   * background, waited for by `connectLate` during the start and logged as an error after it.
   */
  private _startLate(connection: CacheBase): void {
    const spec = this._specOf(connection, false);
    connections.register(spec);
    this._registerChecks([connection]);
    const starting = Promise.resolve().then(() => {
      connection.$leyyo.options();
      return connections.start(this._specOf(connection));
    });
    if (this._isStarting) {
      // `connectLate` reads the error; this copy keeps one nobody waits for from being unhandled.
      starting.catch(() => undefined);
      this._late.push(starting);
      return;
    }
    starting.catch((e: unknown) => {
      log.error('a cache connection attached after the start failed', e, {
        cache: connection.name,
        driver: connection.tech,
      });
    });
  }

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(connection: CacheBase, isEager = connection.$leyyo.isEager()): ConnectionSpec {
    return {
      area: 'cache',
      name: connection.name,
      open: (signal?: AbortSignal) => connection.connect(signal),
      // A client that reconnects on its own counts as open; only an answer tells it is back.
      probe: () => connections.probe(connection),
      // Another driver over this pool (a search engine, a vector store) may open it by itself.
      isOpen: () => connection.isConnected,
      unavailable: () =>
        new CacheUnavailableError({
          connection: connection.name,
          driver: connection.tech,
          op: 'down',
        }),
      direction: connection.direction,
      isEager,
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning with the connection's name.
   */
  @OnShutdown()
  async close(call?: HookCall): Promise<void> {
    cacheAttachWatch.unwatch();
    this._late = [];
    connections.stop('cache');
    const timeoutMs = Math.max(1, Math.floor((call?.timeoutMs ?? DEFAULT_SHUTDOWN_MS) / 2));
    // A close builds nothing: a setup left without .attach() was never started.
    await Promise.all(
      cache.$leyyo.attached().map(async (connection) => {
        const fields = { area: 'cache', connection: connection.name };
        const disconnecting = Promise.resolve()
          .then(() => connection.close(timeoutMs))
          .catch((e: unknown) => {
            log.warn('a cache connection failed to close', e, { cache: connection.name });
          });
        if (await timeLimits.outlasts(disconnecting, timeoutMs)) {
          log.warn('a cache connection did not stop within the host budget', {
            ...fields,
            timeoutMs,
          });
        }
      }),
    );
  }

  /** A non-critical check per connection, registered once per process. */
  private _registerChecks(list: readonly CacheBase[] = cache.list()): void {
    for (const connection of list) {
      const name = `cache-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a connection for its health check, once it was registered. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('cache', name);
    return connection === undefined ? {} : { connection };
  }
}
