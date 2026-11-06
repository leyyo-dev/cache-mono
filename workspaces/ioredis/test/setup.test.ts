import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { IoRedisCache } from '@leyyo/cache-ioredis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  it('[3.1.1] the client does not exist before connecting', () => {
    const redis = IoRedisCache.create('early').cache({ prefix: 't' }).attach();
    expect(redis.isConnected).toBe(false);
    expect(() => redis.native).toThrow(DeveloperError);
  });

  it('[3.1.2] connecting without a URL in code or IOREDIS_URL is a developer error', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const redis = IoRedisCache.create('no-url').cache({ prefix: 't' }).attach();
    const error = await redis.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.cache.ioredis.missing-url');
  });

  it('[3.1.3] closing a connection that never opened does nothing', async () => {
    const redis = IoRedisCache.create('idle').cache({ prefix: 't' }).attach();
    await expect(redis.close()).resolves.toBeUndefined();
  });

  it('[3.1.4] a server that does not answer fails the connect and leaves no client', async () => {
    const redis = IoRedisCache.create('down')
      .ioredis({ url: 'redis://127.0.0.1:1', retryStrategy: () => null })
      .cache({ prefix: 't' })
      .attach();
    await expect(redis.connect()).rejects.toThrow();
    expect(redis.isConnected).toBe(false);
    expect(() => redis.native).toThrow(DeveloperError);
  });
});
