import { describe } from 'vitest';
import { cacheSuite } from '@leyyo/cache/testing';
import { CacheRedis } from '@leyyo/cache-redis';

// Runs the shared suite through a proxy when CACHE_REDIS_PROXY_URL is set (the local my-twemproxy);
// skipped otherwise.
const url = process.env['CACHE_REDIS_PROXY_URL'];

describe.skipIf(url === undefined)('[4] redis proxy', () => {
  cacheSuite(4, (prefix) =>
    CacheRedis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
