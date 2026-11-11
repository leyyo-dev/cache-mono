import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import { CacheHost, CacheSetup, CacheUnavailableError, cache } from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';

/** A memory cache whose open fails while `failOpen` is set, like a server that is down. */
class FlakyMemory extends CacheMemory {
  failOpen = false;

  static flaky(name: string): CacheSetup<FlakyMemory, CacheMemoryOptions> {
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

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  cache.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[6.1] health checks', () => {
  it('[6.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = CacheMemory.create('main').configure({}).attach();
    const host = new CacheHost();
    await host.connect();
    expect((await health.check()).components['cache-main']).toMatchObject({
      status: 'UP',
      critical: false,
    });
    await main.close();
    await host.close();
  });

  it('[6.1.2] an optional cache that cannot open lets the start go on, fails fast and comes back', async () => {
    vi.useFakeTimers();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const sessions = FlakyMemory.flaky('sessions').configure({}).optional().attach();
    sessions.failOpen = true;
    const host = new CacheHost();
    await host.connect();
    expect((await health.check()).components['cache-sessions']).toMatchObject({
      status: 'DOWN',
      critical: false,
      required: false,
    });
    await expect(sessions.get('a')).rejects.toBeInstanceOf(CacheUnavailableError);
    sessions.failOpen = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections.find('cache', 'sessions')?.isUp).toBe(true);
    expect(await sessions.get('a')).toBeUndefined();
    await host.close();
  });

  it('[6.1.3] a required cache that cannot open stops the start', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FlakyMemory.flaky('main').configure({}).attach();
    main.failOpen = true;
    await expect(new CacheHost().connect()).rejects.toBeInstanceOf(CacheUnavailableError);
  });

  it('[6.1.4] the users of a cache show in its health check', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    CacheMemory.create('orders').configure({}).attach();
    const host = new CacheHost();
    await host.connect();
    connections.find('cache', 'orders')?.use('OrderRepo');
    expect((await health.check()).components['cache-orders']).toMatchObject({
      required: true,
      usedBy: ['OrderRepo'],
    });
    await host.close();
  });

  it('[6.1.5] .optional() is called once', () => {
    expect(() => CacheMemory.create('twice').optional().optional()).toThrow(/optional/);
  });
});
