import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import { CacheUnavailableError, type CacheBase } from '@leyyo/cache';

/** The suites set up in this process, so two set up in one millisecond still differ. */
let suiteCount = 0;

/**
 * Opens a fresh connection for the suite. `prefix` (`suite-<pid>-<time>-<count>`) holds the process
 * id, the time the suite was set up and the count of suites in this process, so the suites of other
 * processes, and two set up in the same millisecond, keep their own keys on a shared server.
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
export function cacheSuite(_file: number, create: CacheSuiteFactory): void {
  const prefix = `suite-${String(process.pid)}-${String(Date.now())}-${String(++suiteCount)}`;
  let cache: CacheBase;

  beforeAll(async () => {
    cache = await create(prefix);
    await cache.connect();
  });

  afterAll(async () => {
    await cache.close();
  });

  describe(`values`, () => {
    test(`[cache-t46] writes and reads a value`, async () => {
      await cache.set('a', 'one', 60);
      assert.equal(await cache.get('a'), 'one');
      assert.equal(await cache.get('missing'), undefined);
    });

    test(`[cache-t47] reads many values in their order`, async () => {
      await cache.setMany(
        [
          ['m1', 'x'],
          ['m3', 'z'],
        ],
        60,
      );
      testMatch.same(await cache.getMany(['m1', 'm2', 'm3']), ['x', undefined, 'z']);
      testMatch.same(await cache.getMany([]), []);
    });

    test(`[cache-t48] a value expires after its TTL`, async () => {
      await cache.set('short', 'v', 1);
      await wait(1100);
      assert.equal(await cache.get('short'), undefined);
    });

    test(`[cache-t49] deletes values and counts the existing ones`, async () => {
      await cache.set('d1', 'v', 60);
      assert.equal(await cache.delete(['d1', 'd2']), 1);
      assert.equal(await cache.get('d1'), undefined);
    });

    test(`[cache-t50] keys carry the prefix of the connection`, () => {
      assert.equal(cache.prefix, prefix);
    });

    test(`[cache-t193] setIfAbsent writes only a missing key, and a retired key is not missing`, async () => {
      assert.equal(await cache.setIfAbsent('nx', 'first', 60), true);
      assert.equal(await cache.setIfAbsent('nx', 'second', 60), false);
      assert.equal(await cache.get('nx'), 'first');
      await cache.retire('nx-retired', 2, 60);
      assert.equal(await cache.setIfAbsent('nx-retired', 'v', 60), false);
      await cache.delete(['nx']);
      assert.equal(await cache.setIfAbsent('nx', 'third', 60), true);
      assert.equal(await cache.get('nx'), 'third');
    });

    test(`[cache-t194] of concurrent setIfAbsent calls on one key exactly one writes, and it expires`, async () => {
      const written = await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((v) => cache.setIfAbsent('nx-race', v, 1)),
      );
      assert.equal(written.filter((w) => w).length, 1);
      await wait(1100);
      assert.equal(await cache.setIfAbsent('nx-race', 'again', 60), true);
    });
  });

  describe(`delete if equal`, () => {
    test(`[cache-t196] deleteIfEqual removes a key only while it holds the value`, async () => {
      assert.equal(await cache.setIfAbsent('claim', 'mine', 60), true);
      assert.equal(await cache.deleteIfEqual('claim', 'theirs'), false);
      assert.equal(await cache.get('claim'), 'mine');
      assert.equal(await cache.deleteIfEqual('claim', 'mine'), true);
      assert.equal(await cache.get('claim'), undefined);
      assert.equal(await cache.deleteIfEqual('claim', 'mine'), false);
      assert.equal(await cache.setIfAbsent('claim', 'next', 60), true);
    });

    test(`[cache-t197] a claim that expired and was taken by another caller is not freed by the first`, async () => {
      assert.equal(await cache.setIfAbsent('claim-late', 'first', 1), true);
      await wait(1100);
      assert.equal(await cache.setIfAbsent('claim-late', 'second', 60), true);
      assert.equal(await cache.deleteIfEqual('claim-late', 'first'), false);
      assert.equal(await cache.get('claim-late'), 'second');
      assert.equal(await cache.setIfAbsent('claim-late', 'third', 60), false);
    });

    test(`[cache-t199] deleteIfEqual reads a value without its revision, forgets the revision, and leaves a retired key retired`, async () => {
      await cache.setIfNewer('eq-rev', 'v', 4, 60);
      assert.equal(await cache.deleteIfEqual('eq-rev', 'v'), true);
      assert.equal(await cache.get('eq-rev'), undefined);
      assert.equal(await cache.setIfNewer('eq-rev', 'w', 1, 60), true);
      await cache.retire('eq-retired', 7, 60);
      assert.equal(await cache.deleteIfEqual('eq-retired', ''), false);
      assert.equal(await cache.setIfNewer('eq-retired', 'old', 6, 60), false);
    });

    test(`[cache-t200] of concurrent deleteIfEqual calls on one key exactly one removes it`, async () => {
      await cache.set('eq-race', 'v', 60);
      const removed = await Promise.all(
        [1, 2, 3, 4, 5].map(() => cache.deleteIfEqual('eq-race', 'v')),
      );
      assert.equal(removed.filter((r) => r).length, 1);
      assert.equal(await cache.get('eq-race'), undefined);
    });
  });

  describe(`revisions`, () => {
    test(`[cache-t51] refuses a write older than the cached revision`, async () => {
      assert.equal(await cache.setIfNewer('r1', 'v2', 2, 60), true);
      assert.equal(await cache.setIfNewer('r1', 'v1', 1, 60), false);
      assert.equal(await cache.get('r1'), 'v2');
      assert.equal(await cache.setIfNewer('r1', 'v2b', 2, 60), true);
      assert.equal(await cache.get('r1'), 'v2b');
    });

    test(`[cache-t52] a retired key refuses older writes and takes newer ones`, async () => {
      await cache.setIfNewer('r2', 'v1', 1, 60);
      await cache.retire('r2', 3, 60);
      assert.equal(await cache.get('r2'), undefined);
      assert.equal(await cache.setIfNewer('r2', 'stale', 2, 60), false);
      assert.equal(await cache.get('r2'), undefined);
      assert.equal(await cache.setIfNewer('r2', 'v3', 3, 60), true);
      assert.equal(await cache.get('r2'), 'v3');
    });

    test(`[cache-t53] retiring never lowers the remembered revision`, async () => {
      await cache.retire('r3', 5, 60);
      await cache.retire('r3', 4, 60);
      assert.equal(await cache.setIfNewer('r3', 'v', 4, 60), false);
    });

    test(`[cache-t54] delete forgets the remembered revision`, async () => {
      await cache.retire('r4', 9, 60);
      await cache.delete(['r4']);
      assert.equal(await cache.setIfNewer('r4', 'v', 1, 60), true);
    });

    test(`[cache-t55] a revision in milliseconds keeps its digits; a plain read never shows it`, async () => {
      const at = 1_731_234_567_890;
      assert.equal(await cache.setIfNewer('ms', 'one', at, 60), true);
      assert.equal(await cache.get('ms'), 'one');
      testMatch.same(await cache.getMany(['ms']), ['one']);
      assert.equal(await cache.setIfNewer('ms', 'old', at - 1, 60), false);
      await cache.retire('ms', at - 5, 60);
      assert.equal(await cache.get('ms'), undefined);
      assert.equal(await cache.setIfNewer('ms', 'older', at - 1, 60), false);
      assert.equal(await cache.setIfNewer('ms', 'newer', at + 1, 60), true);
      assert.equal(await cache.get('ms'), 'newer');
    });
  });

  describe(`sets`, () => {
    test(`[cache-t56] adds members and reads them back`, async () => {
      await cache.addToSet('s1', ['a', 'b'], 60);
      await cache.addToSet('s1', ['b', 'c'], 60);
      testMatch.same((await cache.members('s1')).sort(), ['a', 'b', 'c']);
      testMatch.same(await cache.members('s-missing'), []);
    });

    test(`[cache-t57] purge removes reference sets with the keys they hold, and keys`, async () => {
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
      assert.ok((await cache.members('p:$:1')).includes(`${prefix}:p:#code:A`));
      await cache.purge(['p:$:1', 'p:$:missing'], ['p:@:1']);
      testMatch.same(
        await cache.getMany(['p:@:1', 'p:#code:A', 'p:#mail:a', 'p:@:2', 'p:#code:B']),
        [undefined, undefined, undefined, 'two', '2'],
      );
      testMatch.same(await cache.members('p:$:1'), []);
      testMatch.same(await cache.members('p:$:2'), [`${prefix}:p:#code:B`]);
    });

    test(`[cache-t58] follow reads a link and the value of the full key it holds, and drops a link whose target is gone`, async () => {
      await cache.setLinked(
        { target: 'r:@:8', value: 'eight', links: ['r:#code:Y', 'r:#mail:y'], ref: 'r:$:8' },
        60,
      );
      assert.equal(await cache.follow('r:#code:Y'), 'eight');
      assert.equal(await cache.follow('r:#code:none'), undefined);
      await cache.delete(['r:@:8']);
      assert.equal(await cache.follow('r:#code:Y'), undefined);
      assert.equal(await cache.get('r:#code:Y'), undefined);
      testMatch.same(await cache.members('r:$:8'), [`${prefix}:r:#mail:y`]);
      await cache.purge(['r:$:8'], []);
    });

    test(`[cache-t59] setLinked writes the links to the full key of the target and only the links to its reference`, async () => {
      await cache.set('w:@:9', 'nine', 60);
      await cache.setLinked({ target: 'w:@:9', links: ['w:#code:Z'], ref: 'w:$:9' }, 60);
      assert.equal(await cache.get('w:#code:Z'), `${prefix}:w:@:9`);
      assert.equal(await cache.get('w:@:9'), 'nine');
      testMatch.same(await cache.members('w:$:9'), [`${prefix}:w:#code:Z`]);
      await cache.purge(['w:$:9'], ['w:@:9']);
      testMatch.same(await cache.getMany(['w:#code:Z', 'w:@:9']), [undefined, undefined]);
    });
    test(`[cache-t60] deleteByPrefix removes the keys under a prefix, when the keys can be listed`, async () => {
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
        await assert.rejects(cache.deleteByPrefix('z*:'), DeveloperError);
        await cache.delete(['z*:@:{1}', 'z*:#code:A', 'z*:@:{2}', 'zz:@:{3}', 'z*:$:{1}']);
        return;
      }
      // `*` of the prefix is a plain character, not a pattern: `zz:` stays.
      assert.equal(await cache.deleteByPrefix('z*:'), 4);
      testMatch.same(await cache.getMany(['z*:@:{1}', 'z*:#code:A', 'z*:@:{2}', 'zz:@:{3}']), [
        undefined,
        undefined,
        undefined,
        'three',
      ]);
      testMatch.same(await cache.members('z*:$:{1}'), []);
      assert.equal(await cache.deleteByPrefix('z*:'), 0);
      await cache.delete(['zz:@:{3}']);
    });

    test(`[cache-t61] setLinked with a revision writes nothing over a higher one, a retired key too`, async () => {
      const link = { target: 'v:@:7', links: ['v:#code:S'], ref: 'v:$:7' };
      assert.equal(await cache.setLinked({ ...link, value: 'old', revision: 10 }, 60), true);
      assert.equal(await cache.follow('v:#code:S'), 'old');
      // A newer revision kept by setIfNewer: an older linked write leaves it.
      assert.equal(await cache.setIfNewer('v:@:7', 'new', 20, 60), true);
      assert.equal(await cache.setLinked({ ...link, value: 'stale', revision: 15 }, 60), false);
      assert.equal(await cache.get('v:@:7'), 'new');
      // A retired key (a forget) refuses an older linked write, links and value alike.
      await cache.retire('v:@:7', 30, 60);
      await cache.delete(['v:#code:S']);
      assert.equal(await cache.setLinked({ ...link, value: 'stale', revision: 25 }, 60), false);
      assert.equal(await cache.get('v:@:7'), undefined);
      assert.equal(await cache.get('v:#code:S'), undefined);
      // A newer one goes in, and its value reads without its revision.
      assert.equal(await cache.setLinked({ ...link, value: 'newest', revision: 31 }, 60), true);
      assert.equal(await cache.follow('v:#code:S'), 'newest');
      assert.equal(await cache.get('v:@:7'), 'newest');
      await cache.purge(['v:$:7'], ['v:@:7']);
    });
  });

  describe(`checks and failures`, () => {
    test(`[cache-t62] refuses an invalid TTL, revision or key`, async () => {
      await assert.rejects(cache.set('k', 'v', 0), DeveloperError);
      await assert.rejects(cache.set('k', 'v', 1.5), DeveloperError);
      await assert.rejects(cache.setIfNewer('k', 'v', -1, 60), DeveloperError);
      await assert.rejects(cache.get(''), DeveloperError);
    });

    test(`[cache-t63] answers a ping while connected`, async () => {
      await assert.doesNotReject(cache.ping());
    });

    test(`[cache-t64] fails with CacheUnavailableError once closed`, async () => {
      await cache.close();
      assert.equal(cache.isConnected, false);
      await assert.rejects(cache.get('a'), CacheUnavailableError);
      await cache.connect();
      assert.equal(await cache.get('a'), 'one');
    });
  });
}
