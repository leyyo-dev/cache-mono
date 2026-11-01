import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { RedisCache } from '@leyyo/cache-redis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  it('[3.1.1] the client does not exist before connecting', () => {
    const redis = RedisCache.create('early').cache({ prefix: 't' }).attach();
    expect(redis.isConnected).toBe(false);
    expect(() => redis.native).toThrow(DeveloperError);
  });

  it('[3.1.2] connecting without a URL in code or REDIS_URL is a developer error', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const redis = RedisCache.create('no-url').cache({ prefix: 't' }).attach();
    const error = await redis.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.cache.redis.missing-url');
  });

  it('[3.1.3] closing a connection that never opened does nothing', async () => {
    const redis = RedisCache.create('idle').cache({ prefix: 't' }).attach();
    await expect(redis.close()).resolves.toBeUndefined();
  });
});
