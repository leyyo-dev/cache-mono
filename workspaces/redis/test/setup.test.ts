import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  test('[3.1.1] the client does not exist before connecting', () => {
    const redis = CacheRedis.create('early')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    assert.equal(redis.isConnected, false);
    assert.throws(() => redis.native, DeveloperError);
  });

  test('[3.1.2] connecting with its config but without CACHE_REDIS_URL is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const redis = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    await assert.rejects(redis.connect(), ConfigLoadError);
  });

  test('[3.1.3] closing a connection that never opened does nothing', async () => {
    const redis = CacheRedis.create('idle')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    await assert.doesNotReject(redis.close());
  });
});
