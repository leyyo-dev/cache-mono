import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { sourceHooks } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache, type SourceOpened } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts);
// this is what the memory cache reports.

afterEach(() => {
  cache.$testReset();
  sourceHooks.$testReset();
});

describe('hooks', () => {
  test('[cache-t70] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const transport = testTool.transport();
    cache.hook({ opened: (e) => void opened.push(e) });
    cache.hook(transport);
    const item = CacheMemory.create('reports').configure({ prefix: 'app' }).attach();
    await item.connect();
    await item.close();
    await testTool.settle();
    testMatch.like(opened[0], {
      area: 'cache',
      tech: 'memory',
      name: 'reports',
      given: 'options',
      omitted: [],
      hasNative: false,
    });
    assert.match(opened[0]?.driver ?? '', /CacheMemory$/);
    testMatch.same(
      transport.sent.map((i) => i.channel),
      ['cache.opened', 'cache.closed'],
    );
    testMatch.same(transport.sent[0]?.data, opened[0]);
  });

  test('[cache-t179] a hook that never settles delays neither connect nor close', async () => {
    const never = new Promise<void>(() => undefined);
    cache.hook({ opened: () => never, closed: () => never });
    cache.hook({
      send: () => never,
      request: <R>() => new Promise<R>(() => undefined),
      consume: () => Promise.resolve(() => Promise.resolve()),
    });
    const item = CacheMemory.create('slow').configure({ prefix: 'app' }).attach();
    const quick = (work: Promise<void>): Promise<string> =>
      Promise.race([
        work.then(() => 'done'),
        new Promise<string>((resolve) =>
          setTimeout(() => {
            resolve('waiting');
          }, 200),
        ),
      ]);
    assert.equal(await quick(item.connect()), 'done');
    assert.equal(item.isConnected, true);
    assert.equal(await quick(item.close()), 'done');
  });
});
