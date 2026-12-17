import {
  connections,
  type ConnectionSpec,
  Injectable,
  logger,
  type Connection,
  healthChecks,
  type HookCall,
  OnBootstrap,
  OnShutdown,
  timeLimits,
} from '@leyyo/core';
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
 * plugged a health and metrics package into the core. Joins the application when the package is
 * imported; never call it yourself.
 */
@Injectable()
export class CacheHost {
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
    // Read and checked at start, also for a connection that opens later.
    list.forEach((c) => c.$leyyo.options());
    const specs = list.map((c) => this._specOf(c));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(connection: CacheBase): ConnectionSpec {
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
      isEager: connection.$leyyo.isEager(),
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning with the connection's name.
   */
  @OnShutdown()
  async close(call?: HookCall): Promise<void> {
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
  private _registerChecks(): void {
    for (const connection of cache.list()) {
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
