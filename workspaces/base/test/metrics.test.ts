import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { CacheUnavailableError, cache, cacheMetrics } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  cacheMetrics.$testReset();
  cache.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  test('[7.1.1] requests are counted by operation and result, and timed', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new MetricsService();
    cacheMetrics.attach(service);
    cacheMetrics.attach(service);
    const main = CacheMemory.create('main').configure({ prefix: 'test' }).attach();
    await main.connect();
    await main.set('a', '1', 60);
    await main.get('a');
    await main.get('b');
    await main.getMany(['a', 'b', 'c']);
    await main.delete(['a']);
    await main.close();
    await assert.rejects(main.get('a'), CacheUnavailableError);
    const text = await service.render();
    assert.ok(text.includes('cache_requests_total{connection="main",op="set",result="ok"} 1'));
    assert.ok(text.includes('cache_requests_total{connection="main",op="get",result="hit"} 1'));
    assert.ok(text.includes('cache_requests_total{connection="main",op="get",result="miss"} 1'));
    assert.ok(text.includes('cache_requests_total{connection="main",op="get",result="error"} 1'));
    assert.ok(
      text.includes('cache_requests_total{connection="main",op="get-many",result="hit"} 1'),
    );
    assert.ok(
      text.includes('cache_requests_total{connection="main",op="get-many",result="miss"} 2'),
    );
    assert.ok(text.includes('cache_requests_total{connection="main",op="delete",result="ok"} 1'));
    assert.ok(
      text.includes('cache_operation_duration_seconds_count{connection="main",op="get"} 3'),
    );
  });
});
