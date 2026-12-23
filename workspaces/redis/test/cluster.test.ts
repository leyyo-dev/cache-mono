import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheRedis } from '@leyyo/cache-redis';
import { vitestKit } from '@leyyo/test/vitest';

// Runs the shared suite through a Redis Cluster when CACHE_REDIS_CLUSTER_URL is set (the local ly-redis-cluster);
// skipped otherwise.
const url = testTool.envOf('CACHE_REDIS')['clusterUrl'];

describe.skipIf(url === undefined)('redis cluster', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-redis',
    target: 'Redis Cluster 7.0.10 (grokzen/redis-cluster:7.0.10)',
    kind: 'container',
  });
  cacheSuite(5, (prefix) =>
    CacheRedis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .cluster()
      .attach(),
  );
});
