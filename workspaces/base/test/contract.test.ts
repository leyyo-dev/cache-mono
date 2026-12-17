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
  // The contract opens every connection at bootstrap: eager; `lazy` tests the open on the first
  // command (dsr.3.8), cache-t155 and cache-t156 what is the area's own.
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
  lazy: {
    setup: (name) => FlakyMemory.flaky(name).configure({ eager: false }),
    hold: (connection) => {
      let release = (): void => undefined;
      (connection as FlakyMemory).openGate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
      };
    },
  },
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    cacheMetrics.$testReset();
  },
});
