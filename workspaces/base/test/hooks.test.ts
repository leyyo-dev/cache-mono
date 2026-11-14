import { afterEach, describe, expect, it } from 'vitest';
import { sourceHooks } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache, type SourceOpened } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts, [9.7]
// and [9.8]); this is what the memory cache reports.

afterEach(() => {
  cache.$testReset();
  sourceHooks.$testReset();
});

describe('[8.1] hooks', () => {
  it('[8.1.1] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const transport = testTool.transport();
    cache.hook({ opened: (e) => void opened.push(e) });
    cache.hook(transport);
    const item = CacheMemory.create('reports').configure({ prefix: 'app' }).attach();
    await item.connect();
    await item.close();
    await testTool.settle();
    expect(opened[0]).toMatchObject({
      area: 'cache',
      tech: 'memory',
      name: 'reports',
      given: 'options',
      omitted: [],
      hasNative: false,
    });
    expect(opened[0]?.driver).toMatch(/CacheMemory$/);
    expect(transport.sent.map((i) => i.channel)).toEqual(['cache.opened', 'cache.closed']);
    expect(transport.sent[0]?.data).toEqual(opened[0]);
  });
});
