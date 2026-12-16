import { CacheSetup, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';

/**
 * A memory cache whose open fails while `failOpen` is set, like a server that is down, and whose
 * ping and reads fail while `isDropped` is set, like a server cut off after it opened.
 */
export class FlakyMemory extends CacheMemory {
  failOpen = false;
  isDropped = false;

  static flaky(name?: string): CacheSetup<FlakyMemory, CacheMemoryOptions> {
    return new CacheSetup<FlakyMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new FlakyMemory(n, settings),
      undefined,
    );
  }

  protected override open(): Promise<void> {
    if (this.failOpen) {
      return Promise.reject(
        new CacheUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
      );
    }
    return super.open();
  }

  protected override sendPing(): Promise<void> {
    return this.isDropped ? this._dropped('ping') : super.sendPing();
  }

  protected override readOne(key: string): Promise<string | undefined> {
    return this.isDropped ? this._dropped('get') : super.readOne(key);
  }

  private _dropped(op: string): Promise<never> {
    return Promise.reject(
      new CacheUnavailableError({ connection: this.name, driver: this.tech, op }),
    );
  }
}
