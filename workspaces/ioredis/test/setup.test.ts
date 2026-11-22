import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError } from '@leyyo/cache';
import { CACHE_IOREDIS_CONFIG, CacheIoredis } from '@leyyo/cache-ioredis';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('setup without a server', () => {
  test('[cache-t87] the client does not exist before connecting', () => {
    const redis = CacheIoredis.create('early')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    assert.equal(redis.isConnected, false);
    assert.throws(() => redis.native, DeveloperError);
  });

  test('[cache-t88] connecting with its config but without CACHE_IOREDIS_URL is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const redis = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    await assert.rejects(redis.connect(), ConfigLoadError);
  });

  test('[cache-t89] closing a connection that never opened does nothing', async () => {
    const redis = CacheIoredis.create('idle')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    await assert.doesNotReject(redis.close());
  });

  test('[cache-t90] a server that does not answer fails the connect and leaves no client', async () => {
    const redis = CacheIoredis.create('down')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .native({ retryStrategy: () => null })
      .attach();
    await assert.rejects(redis.connect());
    assert.equal(redis.isConnected, false);
    assert.throws(() => redis.native, DeveloperError);
  });

  test('[cache-t91] .cluster() and .proxy() set the topology once', () => {
    const setup = CacheIoredis.create('topology').configure({ url: 'redis://127.0.0.1:1' }).proxy();
    assert.equal(setup.topology, 'proxy');
    assert.throws(
      () => setup.cluster(),
      testMatch.error({ code: 'leyyo.cache.topology-repeated' }),
    );
    assert.equal(setup.attach().topology, 'proxy');
  });
});

describe('errors of the server', () => {
  let made = 0;
  /** The class the driver gives an error of ioredis. */
  const classOf = (e: unknown): unknown => {
    const redis = CacheIoredis.create(`errors-${String(++made)}`)
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .attach();
    return (redis as unknown as { errorClassOf(e: unknown): unknown }).errorClassOf(e);
  };

  /** An error reply as ioredis gives it: its name is `ReplyError`. */
  const reply = (message: string, previousErrors?: Error[]): Error =>
    Object.assign(new Error(message), {
      name: 'ReplyError',
      ...(previousErrors === undefined ? {} : { previousErrors }),
    });

  test('[cache-t92] a limit of the server is CacheQuotaError, another reply CacheServerError', () => {
    assert.equal(classOf(reply('OOM command not allowed')), CacheQuotaError);
    assert.equal(classOf(reply('LOADING Redis is loading')), CacheQuotaError);
    assert.equal(classOf(reply('TRYAGAIN Multiple keys request')), CacheQuotaError);
    assert.equal(classOf(reply('WRONGTYPE Operation against a key')), CacheServerError);
    assert.equal(classOf(reply('MISCONF Redis is configured')), CacheServerError);
  });

  test('[cache-t93] a discarded transaction takes the class of the reply that made it fail', () => {
    const aborted = reply('EXECABORT Transaction discarded', [reply('OOM command not allowed')]);
    assert.equal(classOf(aborted), CacheQuotaError);
  });

  test('[cache-t94] a closed connection or another error of ioredis is left to unavailable', () => {
    assert.equal(classOf(new Error('Connection is closed.')), undefined);
    assert.equal(
      classOf(Object.assign(new Error('x'), { name: 'MaxRetriesPerRequestError' })),
      undefined,
    );
  });
});
