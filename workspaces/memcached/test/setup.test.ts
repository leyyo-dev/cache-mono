import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError } from '@leyyo/cache';
import { CACHE_MEMCACHED_CONFIG, CacheMemcached } from '@leyyo/cache-memcached';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('setup without a server', () => {
  test('[cache-t113] the client does not exist before connecting', () => {
    const mc = CacheMemcached.create('early')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .attach();
    assert.equal(mc.isConnected, false);
    assert.throws(() => mc.native, DeveloperError);
  });

  test('[cache-t114] connecting with its config but without CACHE_MEMCACHED_SERVER is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const mc = CacheMemcached.create().configure(CACHE_MEMCACHED_CONFIG).attach();
    await assert.rejects(mc.connect(), ConfigLoadError);
  });

  test('[cache-t115] closing a connection that never opened does nothing', async () => {
    const mc = CacheMemcached.create('idle')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .attach();
    await assert.doesNotReject(mc.close());
  });

  test('[cache-t116] a server that does not answer fails the connect and leaves no client', async () => {
    const mc = CacheMemcached.create('down')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .native({ connectTimeout: 500, cmdTimeout: 500 })
      .attach();
    await assert.rejects(mc.connect());
    assert.equal(mc.isConnected, false);
  });
});

describe('errors of the server', () => {
  let made = 0;
  /** The class the driver gives an error of memcache-client. */
  const classOf = (e: unknown): unknown => {
    const mc = CacheMemcached.create(`errors-${String(++made)}`)
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .attach();
    return (mc as unknown as { errorClassOf(e: unknown): unknown }).errorClassOf(e);
  };

  /** An error reply as memcache-client gives it: its words in `cmdTokens`. */
  const reply = (...cmdTokens: string[]): Error =>
    Object.assign(new Error(cmdTokens.join(' ')), { cmdTokens });

  test('[cache-t117] a SERVER_ERROR of a limit is CacheQuotaError, another reply CacheServerError', () => {
    assert.equal(classOf(reply('SERVER_ERROR', 'out', 'of', 'memory')), CacheQuotaError);
    assert.equal(
      classOf(reply('SERVER_ERROR', 'object', 'too', 'large', 'for', 'cache')),
      CacheQuotaError,
    );
    assert.equal(classOf(reply('CLIENT_ERROR', 'bad', 'command')), CacheServerError);
    assert.equal(classOf(reply('ERROR')), CacheServerError);
  });

  test('[cache-t118] a socket that failed or closed is left to unavailable', () => {
    assert.equal(classOf(new Error('socket close')), undefined);
    assert.equal(
      classOf(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })),
      undefined,
    );
  });
});
