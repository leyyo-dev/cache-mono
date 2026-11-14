import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache/testing';
import { CacheIoredis } from '@leyyo/cache-ioredis';

// Runs the shared suite through a proxy when CACHE_IOREDIS_PROXY_URL is set (the local my-twemproxy);
// skipped otherwise.
const url = testTool.envOf('CACHE_IOREDIS')['proxyUrl'];

describe.skipIf(url === undefined)('[5] ioredis proxy', () => {
  cacheSuite(5, (prefix) =>
    CacheIoredis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
