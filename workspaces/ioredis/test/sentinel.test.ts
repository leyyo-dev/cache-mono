import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheIoredis } from '@leyyo/cache-ioredis';
import type { Redis, RedisOptions } from '@leyyo/cache-ioredis/sdk';
import { vitestKit } from '@leyyo/test/vitest';
import { LostServer } from './lost-server.ts';
import { sentinelAnswer } from './sentinel-answer.ts';
import { Sentinels } from './sentinels.ts';

afterEach(() => {
  cache.$testReset();
});

/** A sentinel that names `primary`. */
async function sentinelOf(primary: string, others: readonly string[] = []): Promise<LostServer> {
  const sentinel = await LostServer.start({ answer: sentinelAnswer(primary, others) });
  onTestFinished(() => sentinel.stop());
  return sentinel;
}

describe('a Sentinel setup', () => {
  test('[cache-t226] no addresses, no name of the primary, and the URL of a sentinel without the options are developer errors', async () => {
    const sentinels = [{ host: '127.0.0.1', port: 1 }];
    for (const [option, native] of [
      ['sentinels', { sentinels: [], name: 'mymaster' }],
      ['name', { sentinels }],
      ['name', { sentinels, name: '' }],
    ] as [string, RedisOptions][]) {
      assert.throws(
        () =>
          CacheIoredis.create()
            .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
            .native(native)
            .attach(),
        testMatch.error({ code: 'leyyo.cache.ioredis.sentinel-options', params: { option } }),
      );
      cache.$testReset();
    }
    const sentinel = await sentinelOf('127.0.0.1:1');
    const connection = CacheIoredis.create().configure({ url: sentinel.url, prefix: 't' }).attach();
    const error = await testTool.rejectionOf(connection.connect());
    assert.ok(error instanceof DeveloperError, String(error));
    assert.equal(error.code, 'leyyo.cache.ioredis.wrong-topology');
    assert.equal(error.params['server'], 'sentinel');
  });

  test('[cache-t228] the defaults of Leyyo reach ioredis and a given value wins; a closed connection leaves no connection to the sentinels', async () => {
    const primary = await LostServer.start();
    onTestFinished(() => primary.stop());
    const sentinel = await sentinelOf(`127.0.0.1:${String(primary.port)}`);
    const open = async (name: string, native: RedisOptions = {}): Promise<CacheIoredis> => {
      const connection = CacheIoredis.create(name)
        .configure({ url: 'redis://127.0.0.1:1', prefix: 't', commandTimeoutMs: 700 })
        .native({
          sentinels: [{ host: '127.0.0.1', port: sentinel.port }],
          name: 'mymaster',
          ...native,
        })
        .attach();
      await connection.connect();
      return connection;
    };
    const connection = await open('defaults');
    testMatch.like((connection.native as Redis).options, {
      failoverDetector: true,
      sentinelCommandTimeout: 700,
    });
    await vi.waitFor(() => {
      assert.equal(sentinel.activeConnections, 1);
    });
    await connection.close();
    await vi.waitFor(() => {
      assert.equal(sentinel.activeConnections, 0);
      assert.equal(primary.activeConnections, 0);
    });
    const own = await open('own', { failoverDetector: false, sentinelCommandTimeout: 300 });
    testMatch.like((own.native as Redis).options, {
      failoverDetector: false,
      sentinelCommandTimeout: 300,
    });
    await own.close();
  });
});

const set = new Sentinels();

/** The port of the server a connection stands on. */
const portOf = (connection: CacheIoredis): number | undefined =>
  (connection.native as Redis).stream.remotePort;

// Needs CACHE_IOREDIS_SENTINEL_URL and CACHE_IOREDIS_SENTINELS (`ly-redis-sentinel` of the catalog);
// skipped otherwise. It fails the primary over, so nothing else may use the set meanwhile.
describe.skipIf(!set.isSet)('a failover', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-ioredis',
    target: 'Redis 8 with Redis Sentinel: a primary, a replica, three sentinels (redis:8)',
    kind: 'container',
  });

  test('[cache-t227] an ordered failover and a frozen primary: reads and writes come back on the new primary, and an idle connection moves there by itself', async () => {
    const open = async (name: string): Promise<CacheIoredis> => {
      const connection = CacheIoredis.create(name)
        .configure({
          url: set.url,
          prefix: `t227-${String(process.pid)}`,
          commandTimeoutMs: 500,
        })
        .native(set.native)
        .attach();
      onTestFinished(() => connection.close());
      await connection.connect();
      return connection;
    };
    for (const kind of ['order', 'freeze'] as const) {
      await set.whole();
      const before = await set.primary();
      const busy = await open(`busy-${kind}`);
      const idle = await open(`idle-${kind}`);
      assert.equal(portOf(idle), before.port);
      const startedAt = Date.now();
      const failed = { get: [] as number[], set: [] as number[] };
      let movedAt = 0;
      await set[kind]();
      // Until both stand on the new primary, and a second more.
      while (movedAt === 0 || Date.now() - movedAt < 1000) {
        const at = Date.now() - startedAt;
        assert.ok(at < 20_000, `${kind}: not moved after 20 s`);
        await Promise.all([
          busy.set('k', String(at), 60).catch(() => failed.set.push(at)),
          busy.get('k').catch(() => failed.get.push(at)),
        ]);
        const isMoved = [busy, idle].every(
          (c) => c.isConnected && ![undefined, before.port].includes(portOf(c)),
        );
        movedAt ||= isMoved ? Date.now() : 0;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const after = await set.primary();
      assert.notEqual(after.port, before.port);
      assert.equal(portOf(idle), after.port);
      await busy.set('after', kind, 60);
      assert.equal(await idle.get('after'), kind);
      // The last failures come before the move: nothing fails on the new primary.
      for (const times of [failed.get, failed.set]) {
        assert.ok((times.at(-1) ?? 0) <= movedAt - startedAt, times.join());
      }
    }
  }, 120_000);
});
