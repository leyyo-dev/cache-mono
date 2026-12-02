import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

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
  test('[cache-t167] off loopback redis://, or rediss:// without verification, is refused at attach in production; rediss:// goes', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'redis://:secret@cache.internal:6379' }, {}],
      [
        { url: 'rediss://cache.internal:6380' },
        { socket: { tls: true, rejectUnauthorized: false } },
      ],
    ] as const) {
      assert.equal(
        testTool.codeOf(() => CacheRedis.create().configure(options).native(native).attach()),
        'leyyo.core.transport.refused',
      );
      cache.$testReset();
    }
    CacheRedis.create().configure({ url: 'rediss://:secret@cache.internal:6380' }).attach();
    cache.$testReset();
    CacheRedis.create()
      .configure({ url: 'rediss://cache.internal:6380' })
      .native({ socket: { tls: true, ca: 'a private CA' } })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[cache-t168] an exception with a reason is accepted in production, from the options or CACHE_REDIS_INSECURE_REASON', () => {
    load('production', {
      CACHE_REDIS_URL: 'redis://:secret@cache.internal:6379',
      CACHE_REDIS_INSECURE_REASON: 'mTLS by the mesh',
    });
    const main = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    main.$leyyo.options();
    CacheRedis.create('orders')
      .configure({
        url: 'redis://:secret@cache.internal:6379',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'redis', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'redis', name: 'orders', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(transportPolicy.exceptions().length, 2);
    assert.equal(
      testTool.codeOf(() =>
        CacheRedis.create('blank')
          .configure({ url: 'redis://:secret@cache.internal:6379', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[cache-t169] on loopback a plain connection goes without an exception, also from the config', () => {
    load('production', { CACHE_REDIS_URL: 'redis://:secret@127.0.0.1:6379' });
    CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach().$leyyo.options();
    CacheRedis.create('local').configure({ url: 'redis://localhost:6379' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
