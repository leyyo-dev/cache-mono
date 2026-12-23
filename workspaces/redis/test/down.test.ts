import { afterEach } from 'vitest';
import { config } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { cacheDownSuite } from '@leyyo/cache-testing';
import { CacheRedis } from '@leyyo/cache-redis';

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  cache.$testReset();
  config.$testReset();
});

// A port nobody listens on: no server is needed.
cacheDownSuite(12, (name) =>
  CacheRedis.create(name)
    .configure({ url: 'redis://127.0.0.1:1', prefix: 't', commandTimeoutMs: 1000 })
    .attach(),
);
