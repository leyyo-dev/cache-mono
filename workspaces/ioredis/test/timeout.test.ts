import { afterEach, describe, expect, it } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, ServiceUnavailableError } from '@leyyo/core';
import { cache, CacheTimeoutError } from '@leyyo/cache';
import {
  CACHE_IOREDIS_CONFIG,
  CacheIoredis,
  CacheIoredisConfig,
  type Redis,
} from '@leyyo/cache-ioredis';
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

describe('[8.1] command timeout', () => {
  it('[8.1.1] CACHE_IOREDIS_COMMAND_TIMEOUT_MS is 2000 by default and read from the config', () => {
    config.load({ sources: [testTool.source({ CACHE_IOREDIS_URL: 'redis://127.0.0.1:1' })] });
    expect(config.get(CacheIoredisConfig).commandTimeoutMs).toBe(2000);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          CACHE_IOREDIS_URL: 'redis://127.0.0.1:1',
          CACHE_IOREDIS_COMMAND_TIMEOUT_MS: '150',
        }),
      ],
    });
    expect(config.get(CacheIoredisConfig).commandTimeoutMs).toBe(150);
  });

  it('[8.1.2] a wrong CACHE_IOREDIS_COMMAND_TIMEOUT_MS is a config error', async () => {
    config.load({
      sources: [
        testTool.source({
          CACHE_IOREDIS_URL: 'redis://x',
          CACHE_IOREDIS_COMMAND_TIMEOUT_MS: 'soon',
        }),
      ],
    });
    const redis = CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach();
    await expect(redis.connect()).rejects.toThrow(ConfigLoadError);
  });

  it('[8.1.3] a command on a lost server fails in time with CacheTimeoutError, not unavailable', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('lost')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    expect(await redis.get('a')).toBeUndefined();
    server.lose();
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(() => redis.get('a'));
    expect(error).toBeInstanceOf(CacheTimeoutError);
    expect(error).not.toBeInstanceOf(ServiceUnavailableError);
    expect(Date.now() - startedAt).toBeLessThan(1500);
  });

  it('[8.1.4] the ping of a lost server is bounded too', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('ping')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    server.lose();
    await expect(redis.ping()).rejects.toThrow(CacheTimeoutError);
  });

  it('[8.1.5] after a timeout the socket is dropped and the next command is answered', async () => {
    const server = await serverOf();
    const redis = CacheIoredis.create('replaced')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await redis.connect();
    const before = server.connections;
    server.lose();
    await expect(redis.get('a')).rejects.toThrow(CacheTimeoutError);
    await expect.poll(() => server.connections, { timeout: 2000 }).toBeGreaterThan(before);
    await expect
      .poll(() =>
        redis.get('a').then(
          () => 'answered',
          () => 'failed',
        ),
      )
      .toBe('answered');
  });

  it('[8.1.6] opening on a server that never answers fails in time', async () => {
    const server = await serverOf({ silent: true });
    const redis = CacheIoredis.create('silent')
      .configure({ url: server.url, prefix: 't', commandTimeoutMs: 200 })
      .native({ connectTimeout: 200 })
      .attach();
    const startedAt = Date.now();
    await expect(redis.connect()).rejects.toThrow(CacheTimeoutError);
    expect(Date.now() - startedAt).toBeLessThan(1500);
  });

  it('[8.1.7] 0 turns the timeout off', async () => {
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
    expect(result).toBe('waiting');
    // Without a limit, closing waits for that answer too: the client is destroyed instead.
    (redis.native as Redis).disconnect();
  });
});
