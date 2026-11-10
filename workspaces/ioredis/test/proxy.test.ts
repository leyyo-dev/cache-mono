import { describe } from 'vitest';
import { cacheSuite } from '@leyyo/cache/testing';
import { CacheIoredis } from '@leyyo/cache-ioredis';

// Runs the shared suite through a proxy when CACHE_IOREDIS_PROXY_URL is set (the local my-twemproxy);
// skipped otherwise.
const url = process.env['CACHE_IOREDIS_PROXY_URL'];

describe.skipIf(url === undefined)('[5] ioredis proxy', () => {
  cacheSuite(5, (prefix) =>
    CacheIoredis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
