import {
  connections,
  Injectable,
  type Connection,
  OnBootstrap,
  OnShutdown,
  packageGuard,
} from '@leyyo/core';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import { cacheMetrics } from './metrics.ts';
import { cache, type CachePoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const cachePool = cache as CachePoolImpl;

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

/**
 * Puts the cache connections into the lifecycle: they open at bootstrap and close at shutdown.
 * When the application has imported `@leyyo/app-infra`, every connection gets a non-critical
 * health check, `cache-<name>`, and `cacheMetrics` measures the requests. Joins the application when the package is imported; never
 * call it yourself.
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
    await this._attachInfra();
  }

  /** Closes every connection; one that fails to close does not keep the others open. */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('cache');
    await Promise.allSettled(cachePool.list().map((c) => c.close()));
  }

  /**
   * A check per connection and the metrics of `cacheMetrics`, when the application has imported
   * `@leyyo/app-infra`; it is never loaded from here, so an application without it gets no infra endpoints.
   */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    cacheMetrics.attach(infra.metrics);
    for (const connection of cachePool.list()) {
      const name = `cache-${connection.name}`;
      if (!checked.has(name)) {
        infra.health.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
        checked.add(name);
      }
    }
  }

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('cache', name);
    return connection === undefined ? {} : { connection };
  }
}
