import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch, testTool } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import { CacheIoredis } from '@leyyo/cache-ioredis';
import { vitestKit } from '@leyyo/test/vitest';

const env = testTool.envOf('CACHE_IOREDIS');
const servers = { single: env['url'], cluster: env['clusterUrl'], proxy: env['proxyUrl'] };

// A connection set up as one server finds out at open what its server really is, without hanging
// on a proxy; against the local ly-redis, ly-redis-cluster and ly-twemproxy when their URLs are set.
describe.skipIf(Object.values(servers).some((u) => u === undefined))(
  'the server of a connection set up as one server',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/cache-ioredis',
      target:
        'Redis 8, Redis Cluster 7.0.10 and Twemproxy (redis:8, grokzen/redis-cluster:7.0.10, malexer/twemproxy:latest)',
      kind: 'container',
    });
    test('[cache-t105] a single server opens; a cluster node and a proxy are developer errors', async () => {
      const ends: Record<string, string> = {};
      for (const [kind, url] of Object.entries(servers)) {
        const live = CacheIoredis.create(`topology-${kind}`)
          .configure({ url: url ?? '' })
          .attach();
        try {
          await live.connect();
          ends[kind] = 'open';
        } catch (e) {
          assert.ok(e instanceof DeveloperError, String(e));
          ends[kind] = `${e.code}:${String(e.params['server'])}`;
        } finally {
          await live.close();
        }
      }
      testMatch.same(ends, {
        single: 'open',
        cluster: 'leyyo.cache.ioredis.wrong-topology:cluster',
        proxy: 'leyyo.cache.ioredis.wrong-topology:proxy',
      });
    });
  },
);
