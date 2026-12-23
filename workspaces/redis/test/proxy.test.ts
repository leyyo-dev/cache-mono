import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheRedis } from '@leyyo/cache-redis';
import { vitestKit } from '@leyyo/test/vitest';

// Runs the shared suite through a proxy when CACHE_REDIS_PROXY_URL is set (the local ly-twemproxy);
// skipped otherwise.
const url = testTool.envOf('CACHE_REDIS')['proxyUrl'];

describe.skipIf(url === undefined)('redis proxy', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target: 'Twemproxy in front of Redis 8 (malexer/twemproxy:latest)',
    kind: 'container',
  });
  cacheSuite(4, (prefix) =>
    CacheRedis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
