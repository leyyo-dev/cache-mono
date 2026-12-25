import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, connections, ServiceUnavailableError } from '@leyyo/core';
import { cache, CacheHost, CacheTimeoutError, CacheUnavailableError } from '@leyyo/cache';
import {
  CACHE_REDIS_CONFIG,
  CacheRedis,
  CacheRedisConfig,
  type RedisClient,
} from '@leyyo/cache-redis';
import { LostServer } from './lost-server.ts';

const servers: LostServer[] = [];

/** A fake server, stopped after the test. */
async function serverOf(options: { silent?: boolean } = {}): Promise<LostServer> {
  const server = await LostServer.start(options);
  servers.push(server);
  return server;
}

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  await Promise.all(servers.splice(0).map((s) => s.stop()));
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
});

describe('command timeout', () => {
  test('[cache-t135] CACHE_REDIS_COMMAND_TIMEOUT_MS is 2000 by default and read from the config', () => {
    config.load({ sources: [testTool.source({ CACHE_REDIS_URL: 'redis://127.0.0.1:1' })] });
    assert.equal(config.get(CacheRedisConfig).commandTimeoutMs, 2000);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          CACHE_REDIS_URL: 'redis://127.0.0.1:1',
          CACHE_REDIS_COMMAND_TIMEOUT_MS: '150',
        }),
      ],
    });
    assert.equal(config.get(CacheRedisConfig).commandTimeoutMs, 150);
  });

  test('[cache-t136] a wrong CACHE_REDIS_COMMAND_TIMEOUT_MS is a config error', async () => {
    config.load({
      sources: [
        testTool.source({ CACHE_REDIS_URL: 'redis://x', CACHE_REDIS_COMMAND_TIMEOUT_MS: 'soon' }),
      ],
    });
    const redis = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    await assert.rejects(redis.connect(), ConfigLoadError);
  });

  test('[cache-t137] a command on a lost server fails in time with CacheTimeoutError, not unavailable', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('lost')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    assert.equal(await redis.get('a'), undefined);
    server.lose();
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(() => redis.get('a'));
    assert.ok(error instanceof CacheTimeoutError);
    assert.ok(!(error instanceof ServiceUnavailableError));
    assert.ok(Date.now() - startedAt < 1500);
  });

  test('[cache-t138] the ping of a lost server is bounded too', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('ping')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    server.lose();
    await assert.rejects(redis.ping(), CacheTimeoutError);
  });

  test('[cache-t139] after a timeout the connection is replaced and the next command is answered', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('replaced')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    const before = server.connections;
    server.lose();
    await assert.rejects(redis.get('a'), CacheTimeoutError);
    await vi.waitFor(
      () => {
        assert.ok(server.connections > before);
      },
      { timeout: 2000 },
    );
    await vi.waitFor(async () => {
      assert.equal(
        await redis.get('a').then(
          () => 'answered',
          () => 'failed',
        ),
        'answered',
      );
    });
  });

  test('[cache-t242] while a server is frozen the commands fail at once after the first timeouts, and work again once it is back', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('frozen')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .native({ socket: { connectTimeout: 200 } })
      .attach();
    await redis.connect();
    server.freeze();
    await assert.rejects(redis.get('a'), CacheTimeoutError);
    // The replacement gets no answer either: the server is lost, not slow.
    await vi.waitFor(
      () => {
        assert.equal(redis.isConnected, false);
      },
      { timeout: 3000 },
    );
    const startedAt = Date.now();
    for (let index = 0; index < 5; index++) {
      await assert.rejects(redis.get('a'), CacheUnavailableError);
    }
    assert.ok(Date.now() - startedAt < 100);
    server.thaw();
    await vi.waitFor(
      async () => {
        assert.equal(await redis.get('a'), undefined);
      },
      { timeout: 4000 },
    );
  }, 15_000);

  test('[cache-t140] opening on a server that never answers fails in time', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheRedis.create('silent')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .native({ socket: { connectTimeout: 200 } })
      .attach();
    const startedAt = Date.now();
    await assert.rejects(redis.connect(), CacheTimeoutError);
    assert.ok(Date.now() - startedAt < 1500);
  });

  test('[cache-t184] the host forwards an open signal that destroys a stalled Redis socket', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheRedis.create('deadline')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 0 })
      .attach();
    const host = new CacheHost();
    const start = vi.spyOn(connections, 'start');
    const controller = new AbortController();
    await host.connect();

    try {
      const spec = start.mock.calls[0]?.[0];
      assert.ok(spec);
      // The installed Core may predate the optional signal on ConnectionSpec.open.
      const open: (signal?: AbortSignal) => Promise<void> = spec.open;
      const denied = new ServiceUnavailableError({
        connection: redis.name,
        driver: redis.tech,
        op: 'open-timeout',
      });
      const rejected = assert.rejects(open(controller.signal), (error) => error === denied);
      await vi.waitFor(() => {
        assert.equal(server.activeConnections, 1);
      });

      controller.abort(denied);
      await rejected;
      await vi.waitFor(() => {
        assert.equal(server.activeConnections, 0);
      });
      assert.equal(redis.isConnected, false);
    } finally {
      controller.abort();
      await host.close();
      start.mockRestore();
    }
  });

  test('[cache-t185] closing Redis interrupts a handshake even with driver deadlines disabled', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheRedis.create('shutdown')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 0 })
      .attach();
    const rejected = assert.rejects(redis.connect(), ServiceUnavailableError);
    await vi.waitFor(() => {
      assert.equal(server.activeConnections, 1);
    });
    await redis.close();
    await rejected;
    await vi.waitFor(() => {
      assert.equal(server.activeConnections, 0);
    });
    assert.equal(redis.isConnected, false);
  });

  test('[cache-t141] 0 turns the timeout off', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('off')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 0 })
      .attach();
    await redis.connect();
    server.lose();
    const result = await Promise.race([
      redis.get('a').then(
        () => 'answered',
        () => 'failed',
      ),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 400),
      ),
    ]);
    assert.equal(result, 'waiting');
    // Without a limit, closing waits for that answer too: the client is destroyed instead.
    (redis.native as RedisClient).destroy();
  });
});

describe('bounded close', () => {
  test('[cache-t142] without a command timeout, a close on a lost server still ends: the client is destroyed', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('close-off')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 0 })
      .attach();
    await redis.connect();
    const client = redis.native as RedisClient;
    server.lose();
    const pending = redis.get('a').catch(() => 'failed');
    const startedAt = Date.now();
    await redis.close();
    assert.ok(Date.now() - startedAt < 4000);
    assert.equal(client.isOpen, false);
    assert.equal(await pending, 'failed');
  });

  test('[cache-t143] a CACHE_REDIS_COMMAND_TIMEOUT_MS out of range is refused at the open', async () => {
    config.load({
      sources: [
        testTool.source({
          CACHE_REDIS_URL: 'redis://127.0.0.1:1',
          CACHE_REDIS_COMMAND_TIMEOUT_MS: '-5',
        }),
      ],
    });
    const redis = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    assert.equal(
      await testTool.rejectionCodeOf(redis.connect()),
      'leyyo.cache.invalid-command-timeout',
    );
  });
});

describe('the replaced client', () => {
  test('[cache-t144] the client replaced after a timeout is destroyed, never left draining on the lost socket', async () => {
    const server = await serverOf();
    const redis = CacheRedis.create('old-client')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    const old = redis.native as RedisClient;
    let isEnded = false;
    old.on('end', () => {
      isEnded = true;
    });
    server.lose();
    await assert.rejects(redis.get('a'), CacheTimeoutError);
    await vi.waitFor(
      () => {
        assert.notEqual(redis.native, old);
        assert.equal(isEnded, true);
      },
      { timeout: 3000 },
    );
  });
});
