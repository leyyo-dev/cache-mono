import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch, testTool } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import { CacheIoredis } from '@leyyo/cache-ioredis';

const env = testTool.envOf('CACHE_IOREDIS');
const servers = { single: env['url'], cluster: env['clusterUrl'], proxy: env['proxyUrl'] };

// A connection set up as one server finds out at open what its server really is, without hanging
// on a proxy; against the local my-redis, my-redis-cluster and my-twemproxy when their URLs are set.
describe.skipIf(Object.values(servers).some((u) => u === undefined))(
  '[7.1] the server of a connection set up as one server',
  () => {
    test('[7.1.1] a single server opens; a cluster node and a proxy are developer errors', async () => {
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
