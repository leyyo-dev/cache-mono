import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache/testing/suite';
import { CacheRedis } from '@leyyo/cache-redis';

// Runs the shared suite through a Redis Cluster when CACHE_REDIS_CLUSTER_URL is set (the local ly-redis-cluster);
// skipped otherwise.
const url = testTool.envOf('CACHE_REDIS')['clusterUrl'];

describe.skipIf(url === undefined)('redis cluster', () => {
  cacheSuite(5, (prefix) =>
    CacheRedis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .cluster()
      .attach(),
  );
});
