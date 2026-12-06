import {
  connections,
  type ConnectionSpec,
  Injectable,
  logger,
  type Connection,
  healthChecks,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import type { CacheBase } from './base.ts';
import { cache } from './pool.ts';

// The pool with the methods the package uses itself.
const log = logger.named('leyyo.cache.CacheHost');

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
    await Promise.all(specs.map((s) => connections.start(s)));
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
      unavailable: () => new CacheUnavailableError({ cache: connection.name, op: 'down' }),
      direction: connection.direction,
      isEager: connection.$leyyo.isEager(),
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning with the connection's name.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('cache');
    const list = cache.list();
    const results = await Promise.allSettled(list.map((c) => c.close()));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('a cache connection failed to close', r.reason, { cache: list[index]?.name });
      }
    });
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
