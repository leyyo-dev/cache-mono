import { strict as assert } from 'node:assert';
import { describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  CacheRedis,
  ErrorReply,
  redisSingleServer,
  SocketClosedUnexpectedlyError,
  type RedisClient,
} from '@leyyo/cache-redis';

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
  try {
    await work();
  } catch (e) {
    assert.ok(e instanceof DeveloperError);
    return e;
  }
  throw new DeveloperError('test.nothing-thrown');
}

describe('[6.1] single server', () => {
  it('[6.1.1] a single server passes; a cluster and a proxy are developer errors', async () => {
    await redisSingleServer.verify(client('# Cluster\r\ncluster_enabled:0\r\n'), user);
    const cluster = await failure(() =>
      redisSingleServer.verify(client('# Cluster\r\ncluster_enabled:1\r\n'), user),
    );
    expect(cluster.code).toBe('leyyo.cache.redis.not-single-server');
    expect(cluster.params).toMatchObject({
      area: 'search',
      connection: 'main',
      topology: 'cluster',
    });
    const proxy = await failure(() =>
      redisSingleServer.verify(client(new ErrorReply('ERR unknown command')), user),
    );
    expect(proxy.params).toMatchObject({ topology: 'proxy' });
    const closing = await failure(() =>
      redisSingleServer.verify(client(new SocketClosedUnexpectedlyError()), user),
    );
    expect(closing.params).toMatchObject({ topology: 'proxy' });
    // An ACL without INFO cannot tell; nothing is refused.
    await redisSingleServer.verify(
      client(new ErrorReply('NOPERM no permissions to run INFO')),
      user,
    );
  });

  it('[6.1.2] a failure of the network comes out as it is', async () => {
    const down = new Error('connect ECONNREFUSED');
    await expect(redisSingleServer.verify(client('', down), user)).rejects.toBe(down);
  });

  it('[6.1.3] a cache connection set up as a cluster or a proxy is not shared', async () => {
    const plain = CacheRedis.create('single-plain').configure({ url: 'redis://x' }).attach();
    redisSingleServer.assertShareable(plain, user);
    const cluster = CacheRedis.create('single-cluster')
      .configure({ url: 'redis://x' })
      .cluster()
      .attach();
    const proxy = CacheRedis.create('single-proxy')
      .configure({ url: 'redis://x' })
      .proxy()
      .attach();
    expect(
      (
        await failure(() => {
          redisSingleServer.assertShareable(cluster, user);
        })
      ).params,
    ).toMatchObject({
      topology: 'cluster',
      cache: 'single-cluster',
    });
    expect(
      (
        await failure(() => {
          redisSingleServer.assertShareable(proxy, user);
        })
      ).params,
    ).toMatchObject({
      topology: 'proxy',
    });
  });
});

const servers = {
  single: process.env['CACHE_REDIS_URL'],
  cluster: process.env['CACHE_REDIS_CLUSTER_URL'],
  proxy: process.env['CACHE_REDIS_PROXY_URL'],
};

// Against the local my-redis, my-redis-cluster and my-twemproxy when their URLs are set. Each is
// opened as a plain connection (a proxy with .proxy(), which node-redis needs to talk to it), as
// a driver does before it knows what the server is.
describe.skipIf(Object.values(servers).some((u) => u === undefined))(
  '[6.2] single server, live',
  () => {
    it('[6.2.1] the servers answer as a single server, a cluster and a proxy', async () => {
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
      expect(kinds).toEqual({ single: 'single', cluster: 'cluster', proxy: 'proxy' });
    });
  },
);

describe('[6.3] the server of a cache connection', () => {
  it('[6.3.1] .singleServer(...) excludes .cluster() and .proxy()', async () => {
    const setup = CacheRedis.create('single-only')
      .configure({ url: 'redis://x' })
      .singleServer(user);
    expect((await failure(() => void setup.cluster())).code).toBe('leyyo.cache.topology-repeated');
    const proxied = CacheRedis.create('single-proxied').configure({ url: 'redis://x' }).proxy();
    expect((await failure(() => void proxied.singleServer(user))).code).toBe(
      'leyyo.cache.topology-repeated',
    );
  });
});

// A connection set up as one server finds out at open what its server really is, without hanging
// on a proxy; against the local my-redis, my-redis-cluster and my-twemproxy.
describe.skipIf(Object.values(servers).some((u) => u === undefined))(
  '[6.4] the server of a cache connection, live',
  () => {
    it('[6.4.1] a cluster node and a proxy are wrong for a connection set up as one server', async () => {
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
      expect(codes).toEqual({
        single: 'open',
        cluster: 'leyyo.cache.redis.wrong-topology:cluster',
        proxy: 'leyyo.cache.redis.wrong-topology:proxy',
      });
    });

    it('[6.4.2] with .singleServer(...) the error names the driver that needs one server', async () => {
      const live = CacheRedis.create('single-open-driver')
        .configure({ url: servers.proxy ?? '' })
        .singleServer(user)
        .attach();
      const error = await failure(() => live.connect());
      expect(error.code).toBe('leyyo.cache.redis.not-single-server');
      expect(error.params).toMatchObject({ area: 'search', connection: 'main', topology: 'proxy' });
      await live.close();
    });
  },
);
