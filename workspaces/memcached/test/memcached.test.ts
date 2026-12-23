import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { config, DeveloperError, envSource } from '@leyyo/core';
import { CacheQuotaError } from '@leyyo/cache';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheMemcached, CacheMemcachedConfig } from '@leyyo/cache-memcached';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when CACHE_MEMCACHED_SERVER is set (locally ly-memcached); skipped
// otherwise.
const isSet = testTool.envOf('CACHE_MEMCACHED')['server'] !== undefined;

/** The options of the connection: its config, read from the environment, with the prefix. */
const optionsOf = (prefix: string) => ({ server: config.get(CacheMemcachedConfig).server, prefix });

describe.skipIf(!isSet)('memcached', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-memcached',
    target: 'Memcached 1.6 (memcached:1.6)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  cacheSuite(2, (prefix) => CacheMemcached.create(prefix).configure(optionsOf(prefix)).attach());
});

describe.skipIf(!isSet)('memcached only', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-memcached',
    target: 'Memcached 1.6 (memcached:1.6)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  const prefix = `mc-${String(process.pid)}-${String(Date.now())}`;
  let mc: CacheMemcached;

  beforeAll(async () => {
    mc = CacheMemcached.create('only').configure(optionsOf(prefix)).attach();
    await mc.connect();
  });

  afterAll(async () => {
    await mc.close();
  });

  test('[cache-t106] refuses a key Memcached would not take', async () => {
    await assert.rejects(mc.get('with space'), DeveloperError);
    await assert.rejects(mc.get('x'.repeat(250)), DeveloperError);
  });

  test('[cache-t107] a TTL above 30 days is sent as a Unix time and keeps the value', async () => {
    await mc.set('long', 'v', 40 * 24 * 60 * 60);
    assert.equal(await mc.get('long'), 'v');
  });

  test('[cache-t108] text another client wrote reads as missing', async () => {
    await mc.native.set(`${prefix}:foreign`, 'plain', { lifetime: 60 });
    assert.equal(await mc.get('foreign'), undefined);
    testMatch.same(await mc.members('foreign'), []);
  });

  test('[cache-t109] concurrent revision-guarded writes keep the highest revision', async () => {
    const revisions = [3, 7, 1, 5, 6, 2, 4];
    await Promise.all(revisions.map((r) => mc.setIfNewer('race', `v${String(r)}`, r, 60)));
    assert.equal(await mc.get('race'), 'v7');
  });

  test('[cache-t110] concurrent additions to a set keep every member', async () => {
    const members = ['a', 'b', 'c', 'd', 'e', 'f'];
    await Promise.all(members.map((m) => mc.addToSet('race-set', [m], 60)));
    testMatch.same((await mc.members('race-set')).sort(), members);
  });

  test('[cache-t111] a set whose stored text is not JSON reads as missing, not as an error', async () => {
    await mc.native.set(`${prefix}:broken-set`, '*["a",', { lifetime: 60 });
    testMatch.same(await mc.members('broken-set'), []);
    assert.equal(await mc.get('broken-set'), undefined);
  });

  test('[cache-t112] a value larger than the server takes is CacheQuotaError; the connection keeps working', async () => {
    // Memcached takes items of 1 MiB by default.
    await assert.rejects(mc.set('huge', 'x'.repeat(2 * 1024 * 1024), 60), CacheQuotaError);
    await mc.set('after-huge', 'ok', 60);
    assert.equal(await mc.get('after-huge'), 'ok');
  });
});
