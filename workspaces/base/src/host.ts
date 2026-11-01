import { Injectable, OnBootstrap, OnShutdown } from '@leyyo/core';
import { cache, type CachePoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const cachePool = cache as CachePoolImpl;

/**
 * Puts the cache connections into the lifecycle: they open at bootstrap and close at shutdown.
 * Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class CacheHost {
  /**
   * Opens every attached connection.
   * @throws {DeveloperError} `leyyo.cache.not-attached` when a setup was never attached.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    cachePool.verify();
    await Promise.all(cachePool.list().map((c) => c.connect()));
  }

  /** Closes every connection; one that fails to close does not keep the others open. */
  @OnShutdown()
  async close(): Promise<void> {
    await Promise.allSettled(cachePool.list().map((c) => c.close()));
  }
}
