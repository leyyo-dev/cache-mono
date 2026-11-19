import {
  connections,
  Injectable,
  logger,
  type Connection,
  healthChecks,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import { cache, type CachePoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const cachePool = cache as CachePoolImpl;
const log = logger.named('leyyo.cache.CacheHost');

/**
 * Puts the cache connections into the lifecycle: they open at bootstrap and close at shutdown.
 * Every connection gets a non-critical health check, `cache-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `cacheMetrics` measures the requests; they run once the application has
 * plugged a health and metrics package into the core. Joins the application when the package is
 * imported; never call it yourself.
 */
@Injectable()
export class CacheHost {
  /**
   * Attaches the setups left without `.attach()`, then opens every attached connection; a required
   * one that fails stops the start, an optional one (`.optional()`) is tried again in the
   * background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    cachePool.verify();
    await Promise.all(
      cachePool.list().map((c) =>
        connections.open({
          area: 'cache',
          name: c.name,
          open: () => c.connect(),
          // A client that reconnects on its own counts as open; only an answer tells it is back.
          probe: async () => {
            await c.connect();
            await c.ping();
          },
          unavailable: () => new CacheUnavailableError({ cache: c.name, op: 'down' }),
        }),
      ),
    );
    this._registerChecks();
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning with the connection's name.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('cache');
    const list = cachePool.list();
    const results = await Promise.allSettled(list.map((c) => c.close()));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('a cache connection failed to close', r.reason, { cache: list[index]?.name });
      }
    });
  }

  /** A non-critical check per connection, registered once per process. */
  private _registerChecks(): void {
    for (const connection of cachePool.list()) {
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

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('cache', name);
    return connection === undefined ? {} : { connection };
  }
}
