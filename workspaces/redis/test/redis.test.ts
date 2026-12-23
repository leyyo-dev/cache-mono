import { afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, connections, envSource } from '@leyyo/core';
import { cache, CacheServerError, CacheUnavailableError } from '@leyyo/cache';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheRedis, CacheRedisConfig } from '@leyyo/cache-redis';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when CACHE_REDIS_URL is set (locally ly-redis); skipped
// otherwise.
const isSet = testTool.envOf('CACHE_REDIS')['url'] !== undefined;

/** The options of the connection: its config, read from the environment, with the prefix. */
const optionsOf = (prefix: string) => ({ url: config.get(CacheRedisConfig).url, prefix });

describe.skipIf(!isSet)('redis', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target: 'Redis 8 (redis:8)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  cacheSuite(2, (prefix) => CacheRedis.create(prefix).configure(optionsOf(prefix)).attach());
});

describe.skipIf(!isSet)('error replies', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target: 'Redis 8 (redis:8)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    connections.$testReset();
    cache.$testReset();
  });

  test('[cache-t121] a reply of the server (WRONGTYPE) is CacheServerError and leaves the connection up', async () => {
    const prefix = `err-${String(process.pid)}-${String(Date.now())}`;
    const conn = CacheRedis.create('replies').configure(optionsOf(prefix)).optional().attach();
    await connections.open({
      area: 'cache',
      name: 'replies',
      open: () => conn.connect(),
      probe: () => conn.ping(),
      unavailable: () => new CacheUnavailableError({ connection: 'replies', op: 'down' }),
    });
    try {
      await conn.set('plain', 'text', 60);
      // SMEMBERS on a string key: the server answers WRONGTYPE.
      await assert.rejects(conn.members('plain'), CacheServerError);
      assert.equal(connections.find('cache', 'replies')?.isUp, true);
      assert.equal(await conn.get('plain'), 'text');
    } finally {
      await conn.delete(['plain']);
      await conn.close();
    }
  });
});
