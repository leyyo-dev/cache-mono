import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, ServiceUnavailableError } from '@leyyo/core';
import { cache, CacheTimeoutError, CacheUnavailableError } from '@leyyo/cache';
import { CACHE_IOREDIS_CONFIG, CacheIoredis, CacheIoredisConfig } from '@leyyo/cache-ioredis';
import type { Redis } from '@leyyo/cache-ioredis/sdk';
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
  cache.$testReset();
  config.$testReset();
});

describe('command timeout', () => {
  test('[cache-t95] CACHE_IOREDIS_COMMAND_TIMEOUT_MS is 2000 by default and read from the config', () => {
    config.load({ sources: [testTool.source({ CACHE_IOREDIS_URL: 'redis://127.0.0.1:1' })] });
    assert.equal(config.get(CacheIoredisConfig).commandTimeoutMs, 2000);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          CACHE_IOREDIS_URL: 'redis://127.0.0.1:1',
          CACHE_IOREDIS_COMMAND_TIMEOUT_MS: '150',
        }),
      ],
    });
    assert.equal(config.get(CacheIoredisConfig).commandTimeoutMs, 150);
  });

  test('[cache-t96] a wrong CACHE_IOREDIS_COMMAND_TIMEOUT_MS is a config error', async () => {
    config.load({
      sources: [
        testTool.source({
          CACHE_IOREDIS_URL: 'redis://x',
          CACHE_IOREDIS_COMMAND_TIMEOUT_MS: 'soon',
        }),
      ],
    });
    const redis = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    await assert.rejects(redis.connect(), ConfigLoadError);
  });

  test('[cache-t97] a command on a lost server fails in time with CacheTimeoutError, not unavailable', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('lost')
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

  test('[cache-t98] the ping of a lost server is bounded too', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('ping')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    server.lose();
    await assert.rejects(redis.ping(), CacheTimeoutError);
  });

  test('[cache-t99] after a timeout the socket is dropped and the next command is answered', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('replaced')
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

  test('[cache-t100] opening on a server that never answers fails in time', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheIoredis.create('silent')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .native({ connectTimeout: 200 })
      .attach();
    const startedAt = Date.now();
    await assert.rejects(redis.connect(), CacheTimeoutError);
    assert.ok(Date.now() - startedAt < 1500);
  });

  test('[cache-t101] 0 turns the timeout off', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('off')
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
    (redis.native as Redis).disconnect();
  });
});

describe('bounded close', () => {
  test('[cache-t188] close disconnects a stalled ioredis topology probe', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheIoredis.create('probe-close')
      .configure({ url: server.url, commandTimeoutMs: 0 })
      .attach();
    const connecting = redis.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    await testTool.until(() => server.activeConnections === 1);
    await redis.close(40);
    await testTool.until(() => server.activeConnections === 0, { timeoutMs: 200 });
    assert.ok((await connecting) instanceof CacheUnavailableError);
    assert.equal(redis.isConnected, false);
  });

  test('[cache-t102] without a command timeout, a close on a lost server still ends: the connection is dropped', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('close-off')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 0 })
      .attach();
    await redis.connect();
    const client = redis.native as Redis;
    server.lose();
    const pending = redis.get('a').catch(() => 'failed');
    const startedAt = Date.now();
    await redis.close();
    assert.ok(Date.now() - startedAt < 4000);
    await vi.waitFor(() => {
      assert.equal(client.status, 'end');
    });
    assert.equal(await pending, 'failed');
  });

  test('[cache-t103] a QUIT that runs out of its time never fails the close; the connection is dropped', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('close-lost')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    const client = redis.native as Redis;
    server.lose();
    await redis.close();
    await vi.waitFor(() => {
      assert.equal(client.status, 'end');
    });
  });

  test('[cache-t104] a CACHE_IOREDIS_COMMAND_TIMEOUT_MS out of range is refused at the open', async () => {
    config.load({
      sources: [
        testTool.source({
          CACHE_IOREDIS_URL: 'redis://127.0.0.1:1',
          CACHE_IOREDIS_COMMAND_TIMEOUT_MS: '2147483648',
        }),
      ],
    });
    const redis = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    assert.equal(
      await testTool.rejectionCodeOf(redis.connect()),
      'leyyo.cache.invalid-command-timeout',
    );
  });
});
