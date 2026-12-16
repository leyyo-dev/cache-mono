import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError } from '@leyyo/cache';
import * as driver from '@leyyo/cache-upstash';
import { CACHE_UPSTASH_CONFIG, CacheUpstash } from '@leyyo/cache-upstash';

/** Whether @upstash/redis was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// @upstash/redis as it is, telling when it is loaded.
vi.mock('@upstash/redis', async (importOriginal) => {
  library.isLoaded = true;
  return importOriginal();
});

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

/** A connection to a port nobody listens on. */
const down = (name: string) =>
  CacheUpstash.create(name)
    .configure({ url: 'http://127.0.0.1:1', token: 't', prefix: 't', commandTimeoutMs: 500 })
    .attach();

describe('setup without a server', () => {
  test('[cache-t204] the client does not exist before connecting; @upstash/redis loads only then, and the main entry re-exports nothing of it', async () => {
    assert.equal(Object.keys(driver).includes('Redis'), false);
    const up = down('early');
    assert.equal(up.isConnected, false);
    assert.throws(() => up.native, DeveloperError);
    assert.equal(library.isLoaded, false);
    await assert.rejects(up.connect());
    assert.equal(library.isLoaded, true);
    assert.equal(up.isConnected, false);
    await assert.doesNotReject(up.close());
  });

  test('[cache-t205] its config without CACHE_UPSTASH_URL is a config error; plain HTTP off loopback is refused', async () => {
    config.load({ sources: [testTool.source()] });
    const up = CacheUpstash.create().configure(CACHE_UPSTASH_CONFIG).attach();
    await assert.rejects(up.connect(), ConfigLoadError);
    assert.throws(
      () =>
        CacheUpstash.create('plain')
          .configure({ url: 'http://cache.example.com', token: 't', prefix: 't' })
          .attach(),
      DeveloperError,
    );
  });

  test('[cache-t206] an error reply of a limit is CacheQuotaError, a token or another reply CacheServerError, a failed request unavailable', async () => {
    const up = down('errors');
    await assert.rejects(up.connect());
    const { errors } = await import('@upstash/redis');
    const classOf = (e: unknown): unknown =>
      (up as unknown as { errorClassOf(e: unknown): unknown }).errorClassOf(e);
    assert.equal(classOf(new errors.UpstashError('OOM command not allowed')), CacheQuotaError);
    assert.equal(
      classOf(new errors.UpstashError('ERR max daily request limit exceeded')),
      CacheQuotaError,
    );
    assert.equal(classOf(new errors.UpstashError('Invalid token')), CacheServerError);
    assert.equal(classOf(new errors.UpstashError('ERR unknown command')), CacheServerError);
    assert.equal(classOf(new TypeError('fetch failed')), undefined);
  });
});
