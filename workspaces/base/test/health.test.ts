import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { CacheHost, cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(async () => {
  vi.useRealTimers();
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('[6.1] health checks', () => {
  test('[6.1.4] the users of a cache show in its health check', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    CacheMemory.create('orders').configure({}).attach();
    const host = new CacheHost();
    await host.connect();
    connections.find('cache', 'orders')?.use('OrderRepo');
    const check = infra.checks.get('cache-orders');
    assert.ok(check?.connection !== undefined);
    assert.equal(check.critical, false);
    assert.equal(check.connection.isRequired, true);
    assert.deepEqual(check.connection.users, ['OrderRepo']);
    await host.close();
  });
});
