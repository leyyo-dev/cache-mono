import { CacheSetup, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';

/** A memory cache whose open fails while `failOpen` is set, like a server that is down. */
export class FlakyMemory extends CacheMemory {
  failOpen = false;

  static flaky(name?: string): CacheSetup<FlakyMemory, CacheMemoryOptions> {
    return new CacheSetup<FlakyMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new FlakyMemory(n, settings),
      undefined,
    );
  }

  protected override open(): Promise<void> {
    if (this.failOpen) {
      return Promise.reject(new CacheUnavailableError({ cache: this.name, op: 'connect' }));
    }
    return super.open();
  }
}
