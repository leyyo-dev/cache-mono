import { connections } from '@leyyo/core';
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
  drop: (connection, isDropped) => {
    (connection as FlakyMemory).isDropped = isDropped;
  },
  infra: true,
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    cacheMetrics.$testReset();
  },
});
