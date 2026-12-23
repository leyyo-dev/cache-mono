import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheIoredis } from '@leyyo/cache-ioredis';
import { vitestKit } from '@leyyo/test/vitest';

// Runs the shared suite through a proxy when CACHE_IOREDIS_PROXY_URL is set (the local ly-twemproxy);
// skipped otherwise.
const url = testTool.envOf('CACHE_IOREDIS')['proxyUrl'];

describe.skipIf(url === undefined)('ioredis proxy', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-ioredis',
    target: 'Twemproxy in front of Redis 8 (malexer/twemproxy:latest)',
    kind: 'container',
  });
  cacheSuite(5, (prefix) =>
    CacheIoredis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .proxy()
      .attach(),
  );
});
