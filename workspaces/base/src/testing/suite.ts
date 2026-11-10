import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import { CacheUnavailableError, type CacheBase } from '@leyyo/cache';

/**
 * Opens a fresh connection for the suite. `prefix` is unique per call, so suites never see each
 * other's keys on a shared server.
 */
export type CacheSuiteFactory = (prefix: string) => CacheBase | Promise<CacheBase>;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * The behaviour every cache driver must have:
 * `cacheSuite(1, (prefix) => CacheRedis.create(prefix).configure({ url, prefix }).attach())`.
 * The suite connects and closes the connection itself.
 */
export function cacheSuite(file: number, create: CacheSuiteFactory): void {
  const prefix = `suite-${String(process.pid)}-${String(Date.now())}`;
  let cache: CacheBase;

  beforeAll(async () => {
    cache = await create(prefix);
    await cache.connect();
  });

  afterAll(async () => {
    await cache.close();
  });

  describe(`[${String(file)}.1] values`, () => {
    it(`[${String(file)}.1.1] writes and reads a value`, async () => {
      await cache.set('a', 'one', 60);
      expect(await cache.get('a')).toBe('one');
      expect(await cache.get('missing')).toBeUndefined();
    });

    it(`[${String(file)}.1.2] reads many values in their order`, async () => {
      await cache.setMany(
        [
          ['m1', 'x'],
          ['m3', 'z'],
        ],
        60,
      );
      expect(await cache.getMany(['m1', 'm2', 'm3'])).toEqual(['x', undefined, 'z']);
      expect(await cache.getMany([])).toEqual([]);
    });

    it(`[${String(file)}.1.3] a value expires after its TTL`, async () => {
      await cache.set('short', 'v', 1);
      await wait(1100);
      expect(await cache.get('short')).toBeUndefined();
    });

    it(`[${String(file)}.1.4] deletes values and counts the existing ones`, async () => {
      await cache.set('d1', 'v', 60);
      expect(await cache.delete(['d1', 'd2'])).toBe(1);
      expect(await cache.get('d1')).toBeUndefined();
    });

    it(`[${String(file)}.1.5] keys carry the prefix of the connection`, () => {
      expect(cache.prefix).toBe(prefix);
    });
  });

  describe(`[${String(file)}.2] revisions`, () => {
    it(`[${String(file)}.2.1] refuses a write older than the cached revision`, async () => {
      expect(await cache.setIfNewer('r1', 'v2', 2, 60)).toBe(true);
      expect(await cache.setIfNewer('r1', 'v1', 1, 60)).toBe(false);
      expect(await cache.get('r1')).toBe('v2');
      expect(await cache.setIfNewer('r1', 'v2b', 2, 60)).toBe(true);
      expect(await cache.get('r1')).toBe('v2b');
    });

    it(`[${String(file)}.2.2] a retired key refuses older writes and takes newer ones`, async () => {
      await cache.setIfNewer('r2', 'v1', 1, 60);
      await cache.retire('r2', 3, 60);
      expect(await cache.get('r2')).toBeUndefined();
      expect(await cache.setIfNewer('r2', 'stale', 2, 60)).toBe(false);
      expect(await cache.get('r2')).toBeUndefined();
      expect(await cache.setIfNewer('r2', 'v3', 3, 60)).toBe(true);
      expect(await cache.get('r2')).toBe('v3');
    });

    it(`[${String(file)}.2.3] retiring never lowers the remembered revision`, async () => {
      await cache.retire('r3', 5, 60);
      await cache.retire('r3', 4, 60);
      expect(await cache.setIfNewer('r3', 'v', 4, 60)).toBe(false);
    });

    it(`[${String(file)}.2.4] delete forgets the remembered revision`, async () => {
      await cache.retire('r4', 9, 60);
      await cache.delete(['r4']);
      expect(await cache.setIfNewer('r4', 'v', 1, 60)).toBe(true);
    });

    it(`[${String(file)}.2.5] a revision in milliseconds keeps its digits; a plain read never shows it`, async () => {
      const at = 1_731_234_567_890;
      expect(await cache.setIfNewer('ms', 'one', at, 60)).toBe(true);
      expect(await cache.get('ms')).toBe('one');
      expect(await cache.getMany(['ms'])).toEqual(['one']);
      expect(await cache.setIfNewer('ms', 'old', at - 1, 60)).toBe(false);
      await cache.retire('ms', at - 5, 60);
      expect(await cache.get('ms')).toBeUndefined();
      expect(await cache.setIfNewer('ms', 'older', at - 1, 60)).toBe(false);
      expect(await cache.setIfNewer('ms', 'newer', at + 1, 60)).toBe(true);
      expect(await cache.get('ms')).toBe('newer');
    });
  });

  describe(`[${String(file)}.3] sets`, () => {
    it(`[${String(file)}.3.1] adds members and reads them back`, async () => {
      await cache.addToSet('s1', ['a', 'b'], 60);
      await cache.addToSet('s1', ['b', 'c'], 60);
      expect((await cache.members('s1')).sort()).toEqual(['a', 'b', 'c']);
      expect(await cache.members('s-missing')).toEqual([]);
    });

    it(`[${String(file)}.3.2] purge removes reference sets with the keys they hold, and keys`, async () => {
      await cache.setMany(
        [
          ['p:@:1', 'one'],
          ['p:#code:A', '1'],
          ['p:#mail:a', '1'],
          ['p:@:2', 'two'],
          ['p:#code:B', '2'],
        ],
        60,
      );
      await cache.addRefs('p:$:1', ['p:#code:A', 'p:#mail:a'], 60);
      await cache.addRefs('p:$:2', ['p:#code:B'], 60);
      expect(await cache.members('p:$:1')).toContain(`${prefix}:p:#code:A`);
      await cache.purge(['p:$:1', 'p:$:missing'], ['p:@:1']);
      expect(
        await cache.getMany(['p:@:1', 'p:#code:A', 'p:#mail:a', 'p:@:2', 'p:#code:B']),
      ).toEqual([undefined, undefined, undefined, 'two', '2']);
      expect(await cache.members('p:$:1')).toEqual([]);
      expect(await cache.members('p:$:2')).toEqual([`${prefix}:p:#code:B`]);
    });

    it(`[${String(file)}.3.4] follow reads a link and the value of the full key it holds, and drops a link whose target is gone`, async () => {
      await cache.setLinked(
        { target: 'r:@:8', value: 'eight', links: ['r:#code:Y', 'r:#mail:y'], ref: 'r:$:8' },
        60,
      );
      expect(await cache.follow('r:#code:Y')).toBe('eight');
      expect(await cache.follow('r:#code:none')).toBeUndefined();
      await cache.delete(['r:@:8']);
      expect(await cache.follow('r:#code:Y')).toBeUndefined();
      expect(await cache.get('r:#code:Y')).toBeUndefined();
      expect(await cache.members('r:$:8')).toEqual([`${prefix}:r:#mail:y`]);
      await cache.purge(['r:$:8'], []);
    });

    it(`[${String(file)}.3.5] setLinked writes the links to the full key of the target and only the links to its reference`, async () => {
      await cache.set('w:@:9', 'nine', 60);
      await cache.setLinked({ target: 'w:@:9', links: ['w:#code:Z'], ref: 'w:$:9' }, 60);
      expect(await cache.get('w:#code:Z')).toBe(`${prefix}:w:@:9`);
      expect(await cache.get('w:@:9')).toBe('nine');
      expect(await cache.members('w:$:9')).toEqual([`${prefix}:w:#code:Z`]);
      await cache.purge(['w:$:9'], ['w:@:9']);
      expect(await cache.getMany(['w:#code:Z', 'w:@:9'])).toEqual([undefined, undefined]);
    });
    it(`[${String(file)}.3.6] deleteByPrefix removes the keys under a prefix, when the keys can be listed`, async () => {
      await cache.setMany(
        [
          ['z*:@:{1}', 'one'],
          ['z*:#code:A', 'a'],
          ['z*:@:{2}', 'two'],
          ['zz:@:{3}', 'three'],
        ],
        60,
      );
      await cache.addRefs('z*:$:{1}', ['z*:#code:A'], 60);
      if (!cache.canScan) {
        await expect(cache.deleteByPrefix('z*:')).rejects.toThrow(DeveloperError);
        await cache.delete(['z*:@:{1}', 'z*:#code:A', 'z*:@:{2}', 'zz:@:{3}', 'z*:$:{1}']);
        return;
      }
      // `*` of the prefix is a plain character, not a pattern: `zz:` stays.
      expect(await cache.deleteByPrefix('z*:')).toBe(4);
      expect(await cache.getMany(['z*:@:{1}', 'z*:#code:A', 'z*:@:{2}', 'zz:@:{3}'])).toEqual([
        undefined,
        undefined,
        undefined,
        'three',
      ]);
      expect(await cache.members('z*:$:{1}')).toEqual([]);
      expect(await cache.deleteByPrefix('z*:')).toBe(0);
      await cache.delete(['zz:@:{3}']);
    });
  });

  describe(`[${String(file)}.4] checks and failures`, () => {
    it(`[${String(file)}.4.1] refuses an invalid TTL, revision or key`, async () => {
      await expect(cache.set('k', 'v', 0)).rejects.toThrow(DeveloperError);
      await expect(cache.set('k', 'v', 1.5)).rejects.toThrow(DeveloperError);
      await expect(cache.setIfNewer('k', 'v', -1, 60)).rejects.toThrow(DeveloperError);
      await expect(cache.get('')).rejects.toThrow(DeveloperError);
    });

    it(`[${String(file)}.4.2] answers a ping while connected`, async () => {
      await expect(cache.ping()).resolves.toBeUndefined();
    });

    it(`[${String(file)}.4.3] fails with CacheUnavailableError once closed`, async () => {
      await cache.close();
      expect(cache.isConnected).toBe(false);
      await expect(cache.get('a')).rejects.toThrow(CacheUnavailableError);
      await cache.connect();
      expect(await cache.get('a')).toBe('one');
    });
  });
}
