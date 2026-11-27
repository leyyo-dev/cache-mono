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
  // The contract opens every connection at bootstrap: eager, as before a connection opened on its
  // first command (broker-308); the lazy open is covered by cache-t154 and the tests after it.
  setup: (name) => FlakyMemory.flaky(name).configure({ eager: true }),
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
