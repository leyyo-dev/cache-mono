import { afterEach } from 'vitest';
import { config } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { cacheDownSuite } from '@leyyo/cache-testing';
import { CacheUpstash } from '@leyyo/cache-upstash';

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  cache.$testReset();
  config.$testReset();
});

// A port nobody listens on: no server is needed.
cacheDownSuite(4, (name) =>
  CacheUpstash.create(name)
    .configure({ url: 'http://127.0.0.1:1', token: 't', prefix: 't', commandTimeoutMs: 1000 })
    .attach(),
);
