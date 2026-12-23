import { afterEach } from 'vitest';
import { config } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { cacheDownSuite } from '@leyyo/cache-testing';
import { CacheMemcached } from '@leyyo/cache-memcached';

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  cache.$testReset();
  config.$testReset();
});

// A port nobody listens on: no server is needed.
cacheDownSuite(7, (name) =>
  CacheMemcached.create(name)
    .configure({ server: '127.0.0.1:1', prefix: 't', commandTimeoutMs: 1000 })
    .attach(),
);
