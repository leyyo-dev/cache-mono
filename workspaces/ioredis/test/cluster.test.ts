import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { cacheSuite } from '@leyyo/cache/testing/suite';
import { CacheIoredis } from '@leyyo/cache-ioredis';

// Runs the shared suite through a Redis Cluster when CACHE_IOREDIS_CLUSTER_URL is set (the local ly-redis-cluster);
// skipped otherwise.
const url = testTool.envOf('CACHE_IOREDIS')['clusterUrl'];

describe.skipIf(url === undefined)('ioredis cluster', () => {
  cacheSuite(6, (prefix) =>
    CacheIoredis.create(prefix)
      .configure({ url: url ?? '', prefix })
      .cluster()
      .attach(),
  );
});
