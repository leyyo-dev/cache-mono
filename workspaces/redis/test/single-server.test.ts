import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch, testTool } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import {
  CacheRedis,
  redisSingleServer,
  type CacheRedisSetup,
  type RedisClient,
} from '@leyyo/cache-redis';
import { ErrorReply, SocketClosedUnexpectedlyError } from '@leyyo/cache-redis/sdk';
import { vitestKit } from '@leyyo/test/vitest';

const user = { area: 'search', name: 'main' };

/** A client whose `INFO cluster` answers `reply`, or fails with it. */
function client(reply: string | Error, ping?: Error): RedisClient {
  return {
    ping: () => (ping === undefined ? Promise.resolve('PONG') : Promise.reject(ping)),
    info: () => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)),
  } as unknown as RedisClient;
}

/** The developer error `work` fails with. */
async function failure(work: () => Promise<void> | void): Promise<DeveloperError> {
  const error = await testTool.rejectionOf(work);
  assert.ok(error instanceof DeveloperError);
  return error;
}

describe('single server', () => {
  test('[cache-t128] a single server passes; a cluster and a proxy are developer errors', async () => {
    await redisSingleServer.verify(client('# Cluster\r\ncluster_enabled:0\r\n'), user);
    const cluster = await failure(() =>
      redisSingleServer.verify(client('# Cluster\r\ncluster_enabled:1\r\n'), user),
    );
    assert.equal(cluster.code, 'leyyo.cache.redis.not-single-server');
    testMatch.like(cluster.params, {
      area: 'search',
      connection: 'main',
      topology: 'cluster',
    });
    const proxy = await failure(() =>
      redisSingleServer.verify(client(new ErrorReply('ERR unknown command')), user),
    );
    testMatch.like(proxy.params, { topology: 'proxy' });
    const closing = await failure(() =>
      redisSingleServer.verify(client(new SocketClosedUnexpectedlyError()), user),
    );
    testMatch.like(closing.params, { topology: 'proxy' });
    // An ACL without INFO cannot tell; nothing is refused.
    await redisSingleServer.verify(
      client(new ErrorReply('NOPERM no permissions to run INFO')),
      user,
    );
  });

  test('[cache-t129] a failure of the network comes out as it is', async () => {
    const down = new Error('connect ECONNREFUSED');
    await assert.rejects(redisSingleServer.verify(client('', down), user), (e: unknown) => {
      assert.equal(e, down);
      return true;
    });
  });

  test('[cache-t130] a cache connection set up as a cluster or a proxy is not shared', async () => {
    const plain = CacheRedis.create('single-plain').configure({ url: 'rediss://x' }).attach();
    redisSingleServer.assertShareable(plain, user);
    const cluster = CacheRedis.create('single-cluster')
      .configure({ url: 'rediss://x' })
      .cluster()
      .attach();
    const proxy = CacheRedis.create('single-proxy')
      .configure({ url: 'rediss://x' })
      .proxy()
      .attach();
    testMatch.like(
      (
        await failure(() => {
          redisSingleServer.assertShareable(cluster, user);
        })
      ).params,
      {
        topology: 'cluster',
        cache: 'single-cluster',
      },
    );
    testMatch.like(
      (
        await failure(() => {
          redisSingleServer.assertShareable(proxy, user);
        })
      ).params,
      {
        topology: 'proxy',
      },
    );
  });
});

const env = testTool.envOf('CACHE_REDIS');
const servers = { single: env['url'], cluster: env['clusterUrl'], proxy: env['proxyUrl'] };

// Against the local ly-redis, ly-redis-cluster and ly-twemproxy when their URLs are set. Each is
// opened as a plain connection (a proxy with .proxy(), which node-redis needs to talk to it), as
// a driver does before it knows what the server is.
describe.skipIf(Object.values(servers).some((u) => u === undefined))('single server, live', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target:
      'Redis 8, Redis Cluster 7.0.10 and Twemproxy (redis:8, grokzen/redis-cluster:7.0.10, malexer/twemproxy:latest)',
    kind: 'container',
  });
  test('[cache-t131] the servers answer as a single server, a cluster and a proxy', async () => {
    const kinds: Record<string, string> = {};
    for (const [kind, url] of Object.entries(servers)) {
      // As .proxy(): RESP2, no client info and no probe, so it opens on any of them.
      const live = CacheRedis.create(`single-live-${kind}`)
        .configure({ url: url ?? '' })
        .proxy()
        .attach();
      await live.connect();
      try {
        await redisSingleServer.verify(live.native as RedisClient, user);
        kinds[kind] = 'single';
      } catch (e) {
        kinds[kind] = e instanceof DeveloperError ? String(e.params['topology']) : 'failed';
      } finally {
        await live.close();
      }
    }
    testMatch.same(kinds, { single: 'single', cluster: 'cluster', proxy: 'proxy' });
  });
});

describe('the server of a cache connection', () => {
  test('[cache-t132] .singleServer(...) excludes .cluster() and .proxy()', () => {
    const setup = CacheRedis.create('single-only')
      .configure({ url: 'rediss://x' })
      .singleServer(user);
    assert.equal(
      testTool.codeOf(() => setup.cluster()),
      'leyyo.cache.topology-repeated',
    );
    const proxied = CacheRedis.create('single-proxied').configure({ url: 'rediss://x' }).proxy();
    assert.equal(
      testTool.codeOf(() => proxied.singleServer(user)),
      'leyyo.cache.topology-repeated',
    );
  });
});

// A connection set up as one server finds out at open what its server really is, without hanging
// on a proxy; against the local ly-redis, ly-redis-cluster and ly-twemproxy.
describe.skipIf(Object.values(servers).some((u) => u === undefined))(
  'the server of a cache connection, live',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/cache-redis',
      target:
        'Redis 8, Redis Cluster 7.0.10 and Twemproxy (redis:8, grokzen/redis-cluster:7.0.10, malexer/twemproxy:latest)',
      kind: 'container',
    });
    test('[cache-t133] a cluster node and a proxy are wrong for a connection set up as one server', async () => {
      const codes: Record<string, string> = {};
      for (const [kind, url] of Object.entries(servers)) {
        const live = CacheRedis.create(`single-open-${kind}`)
          .configure({ url: url ?? '' })
          .attach();
        try {
          await live.connect();
          codes[kind] = 'open';
        } catch (e) {
          codes[kind] =
            e instanceof DeveloperError ? `${e.code}:${String(e.params['server'])}` : 'failed';
        } finally {
          await live.close();
        }
      }
      testMatch.same(codes, {
        single: 'open',
        cluster: 'leyyo.cache.redis.wrong-topology:cluster',
        proxy: 'leyyo.cache.redis.wrong-topology:proxy',
      });
    });

    test('[cache-t134] with .singleServer(...) the error names the driver that needs one server', async () => {
      const live = CacheRedis.create('single-open-driver')
        .configure({ url: servers.proxy ?? '' })
        .singleServer(user)
        .attach();
      const error = await testTool.rejectionOf(live.connect());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.cache.redis.not-single-server');
      testMatch.like(error.params, { area: 'search', connection: 'main', topology: 'proxy' });
      await live.close();
    });
  },
);

// Against a sentinel of `ly-redis-sentinel`, whose addresses the other Redis driver's keys name
// (CACHE_IOREDIS_SENTINEL_URL, CACHE_IOREDIS_SENTINELS); skipped otherwise. Nothing is failed over.
const { sentinels, sentinelUrl } = testTool.envOf('CACHE_IOREDIS');

describe.skipIf(sentinels === undefined || sentinelUrl === undefined)('a sentinel', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target: 'Redis 8 with Redis Sentinel: a primary, a replica, three sentinels (redis:8)',
    kind: 'container',
  });
  test('[cache-t229] the URL of a sentinel is a developer error at the open, for a cache and for a driver that needs one server', async () => {
    const url = new URL(sentinelUrl ?? '');
    url.username = '';
    url.host = (sentinels ?? '').split(',')[0] ?? '';
    const setup = (name: string): CacheRedisSetup =>
      CacheRedis.create(name).configure({ url: url.href });
    const plain = await failure(() => setup('sentinel-plain').attach().connect());
    assert.equal(plain.code, 'leyyo.cache.redis.wrong-topology');
    testMatch.like(plain.params, { server: 'sentinel' });
    const driver = await failure(() =>
      setup('sentinel-driver').singleServer(user).attach().connect(),
    );
    assert.equal(driver.code, 'leyyo.cache.redis.not-single-server');
    testMatch.like(driver.params, { area: 'search', topology: 'sentinel' });
  });
});
