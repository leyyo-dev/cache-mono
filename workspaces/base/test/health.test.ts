import { afterEach, describe, test, vi } from 'vitest';
import { config, connections } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import { CacheHost, cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  cache.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[6.1] health checks', () => {
  test('[6.1.4] the users of a cache show in its health check', async () => {
    config.load({ sources: [testTool.source()] });
    CacheMemory.create('orders').configure({}).attach();
    const host = new CacheHost();
    await host.connect();
    connections.find('cache', 'orders')?.use('OrderRepo');
    testMatch.like((await health.check()).components['cache-orders'], {
      required: true,
      usedBy: ['OrderRepo'],
    });
    await host.close();
  });
});
