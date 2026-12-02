import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CACHE_MEMCACHED_CONFIG, CacheMemcached } from '@leyyo/cache-memcached';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

describe('transport policy (common-1660)', () => {
  test('[cache-t173] off loopback a plain server, or TLS without verification, is refused at attach in production; verified TLS goes', () => {
    load('production');
    for (const [options, native] of [
      [{ server: 'cache.internal:11211' }, {}],
      [{ server: 'cache.internal:11211' }, { tls: { rejectUnauthorized: false } }],
    ] as const) {
      assert.equal(
        testTool.codeOf(() => CacheMemcached.create().configure(options).native(native).attach()),
        'leyyo.core.transport.refused',
      );
      cache.$testReset();
    }
    CacheMemcached.create()
      .configure({ server: 'cache.internal:11211' })
      .native({ tls: { ca: 'a private CA' } })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[cache-t174] an exception with a reason is accepted in production, from the options or CACHE_MEMCACHED_INSECURE_REASON', () => {
    load('production', {
      CACHE_MEMCACHED_SERVER: 'cache.internal:11211',
      CACHE_MEMCACHED_INSECURE_REASON: 'mTLS by the mesh',
    });
    const main = CacheMemcached.create().configure(CACHE_MEMCACHED_CONFIG).attach();
    main.$leyyo.options();
    CacheMemcached.create('orders')
      .configure({
        server: 'cache.internal:11211',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'memcached', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'memcached', name: 'orders', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(transportPolicy.exceptions().length, 2);
    assert.equal(
      testTool.codeOf(() =>
        CacheMemcached.create('blank')
          .configure({ server: 'cache.internal:11211', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[cache-t175] on loopback a plain connection goes without an exception, also from the config', () => {
    load('production', { CACHE_MEMCACHED_SERVER: '127.0.0.1:11211' });
    CacheMemcached.create().configure(CACHE_MEMCACHED_CONFIG).attach().$leyyo.options();
    CacheMemcached.create('local').configure({ server: 'localhost:11211' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
