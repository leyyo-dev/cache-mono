import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { sourceHooks } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache, type SourceOpened } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts, [9.7]
// and [9.8]); this is what the memory cache reports.

afterEach(() => {
  cache.$testReset();
  sourceHooks.$testReset();
});

describe('[8.1] hooks', () => {
  test('[8.1.1] a hook object and a transport get opened and closed', async () => {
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
});
