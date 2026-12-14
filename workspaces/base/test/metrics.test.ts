import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, testResets } from '@leyyo/core';
import { testTool, type RecordingInfra } from '@leyyo/core/testing';
import { CacheUnavailableError, cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(async () => {
  cache.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

/** The sum of the values of the measurements of `metric` with these labels. */
function sumOf(
  infra: RecordingInfra,
  metric: string,
  labels: Readonly<Record<string, string>>,
): number {
  const calls = infra.metrics.get(metric)?.calls ?? [];
  return calls
    .filter((c) => Object.entries(labels).every(([k, v]) => c.labels[k] === v))
    .reduce((sum, c) => sum + (c.op === 'observe' ? 1 : c.value), 0);
}

describe('metrics', () => {
  test('[cache-t71] requests are counted by operation and result, and timed', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const main = CacheMemory.create('main').configure({ prefix: 'test' }).attach();
    await main.connect();
    await main.set('a', '1', 60);
    await main.get('a');
    await main.get('b');
    await main.getMany(['a', 'b', 'c']);
    await main.delete(['a']);
    await main.close();
    await assert.rejects(main.get('a'), CacheUnavailableError);
    const requests = (op: string, result: string): number =>
      sumOf(infra, 'cache_requests_total', { connection: 'main', op, result });
    assert.equal(requests('set', 'ok'), 1);
    assert.equal(requests('get', 'hit'), 1);
    assert.equal(requests('get', 'miss'), 1);
    assert.equal(requests('get', 'error'), 1);
    assert.equal(requests('get-many', 'hit'), 1);
    assert.equal(requests('get-many', 'miss'), 2);
    assert.equal(requests('delete', 'ok'), 1);
    assert.equal(
      sumOf(infra, 'cache_operation_duration_seconds', { connection: 'main', op: 'get' }),
      3,
    );
  });

  test('[cache-t201] deleteIfEqual counts as a delete, removed or not', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const main = CacheMemory.create('main').configure({ prefix: 'test' }).attach();
    await main.connect();
    await main.set('a', '1', 60);
    assert.equal(await main.deleteIfEqual('a', '2'), false);
    assert.equal(await main.deleteIfEqual('a', '1'), true);
    await main.close();
    assert.equal(
      sumOf(infra, 'cache_requests_total', { connection: 'main', op: 'delete', result: 'ok' }),
      2,
    );
  });
});
