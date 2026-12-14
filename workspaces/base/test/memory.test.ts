import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { CacheMemory } from '@leyyo/cache/testing';
import { cacheSuite } from '@leyyo/cache-testing';

cacheSuite(2, (prefix) => CacheMemory.create(prefix).configure({ prefix }).attach());

describe('reserved values', () => {
  const memory = CacheMemory.create('reserved').configure({ prefix: 'reserved' }).attach();

  beforeAll(async () => {
    await memory.connect();
  });

  afterAll(async () => {
    await memory.close();
  });

  test('[cache-t180] a value that starts with \\x01, the mark of a value with its revision, is a developer error', async () => {
    const value = '\x01x';
    for (const write of [
      () => memory.set('a', value, 60),
      () => memory.setMany([['a', value]], 60),
      () => memory.setIfNewer('a', value, 1, 60),
      () => memory.setLinked({ target: 'a', links: [], ref: 'r', value }, 60),
    ]) {
      assert.equal(await testTool.rejectionCodeOf(write()), 'leyyo.cache.reserved-value');
    }
    assert.equal(await memory.get('a'), undefined);
  });

  test('[cache-t198] deleteIfEqual with a value that starts with \\x01 is a developer error and removes nothing', async () => {
    await memory.set('kept', 'v', 60);
    assert.equal(
      await testTool.rejectionCodeOf(memory.deleteIfEqual('kept', '\x01v')),
      'leyyo.cache.reserved-value',
    );
    assert.equal(await memory.get('kept'), 'v');
  });
});
