import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CACHE_IOREDIS_CONFIG, CacheIoredis } from '@leyyo/cache-ioredis';
import type { RedisOptions } from '@leyyo/cache-ioredis/sdk';
import { LostServer } from './lost-server.ts';
import { sentinelAnswer } from './sentinel-answer.ts';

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
  test('[cache-t170] off loopback redis://, or TLS without verification, is refused at attach in production; rediss:// goes', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'redis://:secret@cache.internal:6379' }, {}],
      [{ url: 'rediss://cache.internal:6380' }, { tls: { rejectUnauthorized: false } }],
    ] as const) {
      assert.equal(
        testTool.codeOf(() => CacheIoredis.create().configure(options).native(native).attach()),
        'leyyo.core.transport.refused',
      );
      cache.$testReset();
    }
    CacheIoredis.create().configure({ url: 'rediss://:secret@cache.internal:6380' }).attach();
    cache.$testReset();
    CacheIoredis.create()
      .configure({ url: 'redis://cache.internal:6380' })
      .native({ tls: { ca: 'a private CA' } })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[cache-t171] an exception with a reason is accepted in production, from the options or CACHE_IOREDIS_INSECURE_REASON', () => {
    load('production', {
      CACHE_IOREDIS_URL: 'redis://:secret@cache.internal:6379',
      CACHE_IOREDIS_INSECURE_REASON: 'mTLS by the mesh',
    });
    const main = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    main.$leyyo.options();
    CacheIoredis.create('orders')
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
        CacheIoredis.create('blank')
          .configure({ url: 'redis://:secret@cache.internal:6379', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[cache-t172] on loopback a plain connection goes without an exception, also from the config', () => {
    load('production', { CACHE_IOREDIS_URL: 'redis://:secret@127.0.0.1:6379' });
    CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach().$leyyo.options();
    CacheIoredis.create('local').configure({ url: 'redis://localhost:6379' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[cache-t225] with sentinels the policy decides on what ioredis connects to, never on the url: the sentinels at attach, the server they name before it gets the password', async () => {
    load('production');
    const local = 'redis://:secret@127.0.0.1:6379';
    const secure = { sentinelTLS: {}, tls: {} };
    const unverified = { rejectUnauthorized: false };
    const sentinels = [
      { host: '127.0.0.1', port: 26379 },
      { host: 'sentinel-1.internal', port: 26379 },
    ];
    const refused = 'leyyo.core.transport.refused';
    /** The code attaching the connection fails with; `undefined` when it is let through. */
    const attach = (url: string, native: RedisOptions, reason?: string): string | undefined => {
      cache.$testReset();
      return testTool.codeOf(() =>
        CacheIoredis.create()
          .configure({ url, insecure: { reason } })
          .native({ sentinels, name: 'mymaster', ...native })
          .attach(),
      );
    };
    // A url on loopback, which ioredis does not open, hides no sentinel elsewhere.
    assert.equal(attach(local, {}), refused);
    // TLS of one leg does not cover the other.
    assert.equal(attach(local, { tls: {} }), refused);
    assert.equal(attach('rediss://:secret@x', {}), refused);
    assert.equal(attach(local, { sentinelTLS: {} }), refused);
    assert.equal(attach(local, { ...secure, sentinelTLS: unverified }), refused);
    assert.equal(attach(local, { ...secure, tls: unverified }), refused);
    // With this option off ioredis goes to the servers in plain text, whatever `tls` says.
    assert.equal(attach(local, { ...secure, enableTLSForSentinelMode: false }), refused);
    // Both legs in TLS go; a plain url is no connection then.
    assert.equal(attach('redis://:secret@x', secure), undefined);
    assert.equal(attach('rediss://:secret@x', { sentinelTLS: {} }), undefined);
    testMatch.same(transportPolicy.exceptions(), []);
    assert.equal(attach(local, {}, 'mTLS by the mesh'), undefined);
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'redis', address: 'sentinel-1.internal:26379', reason: 'mTLS by the mesh' },
    ]);

    // Sentinels on loopback that name a server elsewhere: known only when the connection opens. The
    // other sentinel they tell gets no password either.
    cache.$testReset();
    transportPolicy.$testReset();
    const sentinel = await LostServer.start({
      answer: sentinelAnswer('192.0.2.7:6379', ['192.0.2.8:26379']),
    });
    onTestFinished(() => sentinel.stop());
    const connection = CacheIoredis.create()
      .configure({ url: local })
      .native({ sentinels: [{ host: '127.0.0.1', port: sentinel.port }], name: 'mymaster' })
      .attach();
    const startedAt = Date.now();
    await assert.rejects(
      connection.connect(),
      testMatch.error({ code: refused, params: { address: '192.0.2.7:6379' } }),
    );
    assert.ok(Date.now() - startedAt < 2000);
  });
});
