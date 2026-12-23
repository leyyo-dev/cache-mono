import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheIoredis } from '@leyyo/cache-ioredis';
import { vitestKit } from '@leyyo/test/vitest';

// Runs the shared suite through a Redis Cluster when CACHE_IOREDIS_CLUSTER_URL is set (the local ly-redis-cluster);
// skipped otherwise.
const url = testTool.envOf('CACHE_IOREDIS')['clusterUrl'];

describe.skipIf(url === undefined)('ioredis cluster', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-ioredis',
    target: 'Redis Cluster 7.0.10 (grokzen/redis-cluster:7.0.10)',
    kind: 'container',
  });
  cacheSuite(6, (prefix) =>
    CacheIoredis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .cluster()
      .attach(),
  );
});
