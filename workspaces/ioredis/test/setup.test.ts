import { afterEach, describe, expect, it } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CACHE_IOREDIS_CONFIG, CacheIoredis } from '@leyyo/cache-ioredis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  it('[3.1.1] the client does not exist before connecting', () => {
    const redis = CacheIoredis.create('early')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    expect(redis.isConnected).toBe(false);
    expect(() => redis.native).toThrow(DeveloperError);
  });

  it('[3.1.2] connecting with its config but without CACHE_IOREDIS_URL is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const redis = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    await expect(redis.connect()).rejects.toThrow(ConfigLoadError);
  });

  it('[3.1.3] closing a connection that never opened does nothing', async () => {
    const redis = CacheIoredis.create('idle')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    await expect(redis.close()).resolves.toBeUndefined();
  });

  it('[3.1.4] a server that does not answer fails the connect and leaves no client', async () => {
    const redis = CacheIoredis.create('down')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .native({ retryStrategy: () => null })
      .attach();
    await expect(redis.connect()).rejects.toThrow();
    expect(redis.isConnected).toBe(false);
    expect(() => redis.native).toThrow(DeveloperError);
  });

  it('[3.1.5] .cluster() and .proxy() set the topology once', () => {
    const setup = CacheIoredis.create('topology').configure({ url: 'redis://127.0.0.1:1' }).proxy();
    expect(setup.topology).toBe('proxy');
    expect(() => setup.cluster()).toThrow(
      expect.objectContaining({ code: 'leyyo.cache.topology-repeated' }) as DeveloperError,
    );
    expect(setup.attach().topology).toBe('proxy');
  });
});
