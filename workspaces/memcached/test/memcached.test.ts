import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import { cacheSuite } from '@leyyo/cache/testing';
import { MemcachedCache } from '@leyyo/cache-memcached';

// Runs against a real server when MEMCACHED_SERVER is set (e.g. the local docker Memcached);
// skipped otherwise.
const server = process.env['MEMCACHED_SERVER'];

describe.skipIf(server === undefined)('[2] memcached', () => {
  cacheSuite(2, (prefix) =>
    MemcachedCache.create(prefix)
      .memcached({ server: server ?? '' })
      .cache({ prefix })
      .attach(),
  );
});

describe.skipIf(server === undefined)('[4.1] memcached only', () => {
  const prefix = `mc-${String(process.pid)}-${String(Date.now())}`;
  let mc: MemcachedCache;

  beforeAll(async () => {
    mc = MemcachedCache.create('only')
      .memcached({ server: server ?? '' })
      .cache({ prefix })
      .attach();
    await mc.connect();
  });

  afterAll(async () => {
    await mc.close();
  });

  it('[4.1.1] refuses a key Memcached would not take', async () => {
    await expect(mc.get('with space')).rejects.toThrow(DeveloperError);
    await expect(mc.get('x'.repeat(250))).rejects.toThrow(DeveloperError);
  });

  it('[4.1.2] a TTL above 30 days is sent as a Unix time and keeps the value', async () => {
    await mc.set('long', 'v', 40 * 24 * 60 * 60);
    expect(await mc.get('long')).toBe('v');
  });

  it('[4.1.3] text another client wrote reads as missing', async () => {
    await mc.native.set(`${prefix}:foreign`, 'plain', { lifetime: 60 });
    expect(await mc.get('foreign')).toBeUndefined();
    expect(await mc.members('foreign')).toEqual([]);
  });

  it('[4.1.4] concurrent revision-guarded writes keep the highest revision', async () => {
    const revisions = [3, 7, 1, 5, 6, 2, 4];
    await Promise.all(revisions.map((r) => mc.setIfNewer('race', `v${String(r)}`, r, 60)));
    expect(await mc.get('race')).toBe('v7');
  });

  it('[4.1.5] concurrent additions to a set keep every member', async () => {
    const members = ['a', 'b', 'c', 'd', 'e', 'f'];
    await Promise.all(members.map((m) => mc.addToSet('race-set', [m], 60)));
    expect((await mc.members('race-set')).sort()).toEqual(members);
  });
});
