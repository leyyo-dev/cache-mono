import { testResets } from '@leyyo/core';
import type { CacheBase } from './base.ts';

/**
 * Tells the host of the connections attached after it opened the others (inside a bootstrap hook
 * that runs after it, or while the application runs), so they join the lifecycle too (record-39).
 * Internal to `@leyyo/cache`.
 */
export interface CacheAttachWatch {
  /** Sets who is told of every connection attached from now on; the host, once it took its list. */
  watch(listener: (connection: CacheBase) => void): void;
  /** Ends the watch; the host at shutdown. */
  unwatch(): void;
  /** Tells the listener of an attached connection; the pool calls it. Nothing without a listener. */
  added(connection: CacheBase): void;
}

class CacheAttachWatchImpl implements CacheAttachWatch {
  private _listener: ((connection: CacheBase) => void) | undefined;

  watch(listener: (connection: CacheBase) => void): void {
    this._listener = listener;
  }

  unwatch(): void {
    this._listener = undefined;
  }

  added(connection: CacheBase): void {
    this._listener?.(connection);
  }
}

/** The watch of the connections attached after `CacheHost` started. */
export const cacheAttachWatch: CacheAttachWatch = new CacheAttachWatchImpl();

// Back to the start in a test: a host of an earlier test never opens what a later one attaches.
testResets.register('leyyo.cache.attach-watch', () => {
  cacheAttachWatch.unwatch();
});
