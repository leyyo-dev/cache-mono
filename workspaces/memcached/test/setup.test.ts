import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { MemcachedCache } from '@leyyo/cache-memcached';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  it('[3.1.1] the client does not exist before connecting', () => {
    const mc = MemcachedCache.create('early').cache({ prefix: 't' }).attach();
    expect(mc.isConnected).toBe(false);
    expect(() => mc.native).toThrow(DeveloperError);
  });

  it('[3.1.2] connecting without a server in code or MEMCACHED_SERVER is a developer error', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const mc = MemcachedCache.create('no-server').cache({ prefix: 't' }).attach();
    const error = await mc.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.cache.memcached.missing-server');
  });

  it('[3.1.3] closing a connection that never opened does nothing', async () => {
    const mc = MemcachedCache.create('idle').cache({ prefix: 't' }).attach();
    await expect(mc.close()).resolves.toBeUndefined();
  });

  it('[3.1.4] a server that does not answer fails the connect and leaves no client', async () => {
    const mc = MemcachedCache.create('down')
      .memcached({ server: '127.0.0.1:1', connectTimeout: 500, cmdTimeout: 500 })
      .cache({ prefix: 't' })
      .attach();
    await expect(mc.connect()).rejects.toThrow();
    expect(mc.isConnected).toBe(false);
  });
});
