import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache/testing/suite';
import { CacheRedis } from '@leyyo/cache-redis';

// Runs the shared suite through a proxy when CACHE_REDIS_PROXY_URL is set (the local ly-twemproxy);
// skipped otherwise.
const url = testTool.envOf('CACHE_REDIS')['proxyUrl'];

describe.skipIf(url === undefined)('redis proxy', () => {
  cacheSuite(4, (prefix) =>
    CacheRedis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
