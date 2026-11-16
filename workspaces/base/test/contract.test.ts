import { connections } from '@leyyo/core';
import '@leyyo/app-infra';
import { health, metrics, MetricsService } from '@leyyo/app-infra';
import { CacheHost, CacheUnavailableError, cache, cacheMetrics } from '@leyyo/cache';
import { dataSourceContractSuite } from '@leyyo/test/vitest';
import { FlakyMemory } from './flaky.ts';

// The contract of a data source area (the leyyo `dsr` rule), through a memory cache that can fail
// to open.
dataSourceContractSuite(11, {
  area: 'cache',
  tech: 'memory',
  pool: cache,
  setup: (name) => FlakyMemory.flaky(name).configure({}),
  bare: (name) => FlakyMemory.flaky(name),
  host: () => new CacheHost(),
  operate: (connection) => connection.get('a'),
  unavailable: CacheUnavailableError,
  failOpen: (connection, isFailing) => {
    (connection as FlakyMemory).failOpen = isFailing;
  },
  health,
  metrics: {
    service: () => new MetricsService(),
    attach: (service) => {
      cacheMetrics.attach(service);
    },
    render: (service) => service.render(),
  },
  reset: () => {
    connections.$testReset();
    health.$testReset();
    // The host attaches the metrics to the service of the process; forget them on both sides.
    metrics.registry.clear();
    cacheMetrics.$testReset();
  },
});
