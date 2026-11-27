import { afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError } from '@leyyo/cache';
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';
import { ErrorReply } from '@leyyo/cache-redis/sdk';
import { ClientClosedError, MultiErrorReply, SimpleError } from 'redis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('setup without a server', () => {
  test('[cache-t122] the client does not exist before connecting', () => {
    const redis = CacheRedis.create('early')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    assert.equal(redis.isConnected, false);
    assert.throws(() => redis.native, DeveloperError);
  });

  test('[cache-t123] connecting with its config but without CACHE_REDIS_URL is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const redis = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    await assert.rejects(redis.connect(), ConfigLoadError);
  });

  test('[cache-t124] closing a connection that never opened does nothing', async () => {
    const redis = CacheRedis.create('idle')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    await assert.doesNotReject(redis.close());
  });
});

describe('errors of the server', () => {
  // The driver loads node-redis when a connection opens, and only an open client meets its errors:
  // an open that fails (nothing listens on port 1) loads it, as the first open of an application does.
  beforeAll(async () => {
    const loader = CacheRedis.create('loader')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    await assert.rejects(loader.connect());
    cache.$testReset();
  });

  let made = 0;
  /** The class the driver gives an error of node-redis. */
  const classOf = (e: unknown): unknown => {
    const redis = CacheRedis.create(`errors-${String(++made)}`)
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    return (redis as unknown as { errorClassOf(e: unknown): unknown }).errorClassOf(e);
  };

  test('[cache-t125] a limit of the server is CacheQuotaError, another reply CacheServerError', () => {
    assert.equal(classOf(new SimpleError('OOM command not allowed')), CacheQuotaError);
    assert.equal(classOf(new ErrorReply('BUSY Redis is busy running a script')), CacheQuotaError);
    assert.equal(classOf(new ErrorReply('LOADING Redis is loading')), CacheQuotaError);
    assert.equal(classOf(new ErrorReply('ERR max number of clients reached')), CacheQuotaError);
    assert.equal(classOf(new ErrorReply('WRONGTYPE Operation against a key')), CacheServerError);
    assert.equal(
      classOf(new ErrorReply('READONLY You cannot write against a read only replica')),
      CacheServerError,
    );
    assert.equal(classOf(new ErrorReply('BUSYGROUP Consumer Group name')), CacheServerError);
  });

  test('[cache-t126] a failed transaction takes the class of its failed reply', () => {
    const replies = ['OK', new ErrorReply('OOM command not allowed')] as unknown as ErrorReply[];
    assert.equal(classOf(new MultiErrorReply(replies, [1])), CacheQuotaError);
  });

  test('[cache-t127] a closed client or another error of node-redis is left to unavailable', () => {
    assert.equal(classOf(new ClientClosedError()), undefined);
    assert.equal(classOf(new Error('Socket closed unexpectedly')), undefined);
  });
});
