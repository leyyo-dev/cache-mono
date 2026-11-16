import './guard.ts';
import './literals.ts';
import type { MetricBackend } from '@leyyo/core';

export {
  CACHE_DEFAULT_COMMAND_TIMEOUT_MS,
  CACHE_DEFAULT_NAME,
  CacheBase,
  type CacheBaseLeyyo,
  type CacheErrorClass,
  type CacheOptions,
  type CacheSettings,
} from './base.ts';
export { CacheTopologyItems, type CacheTopology } from './cache-topology.ts';
export { cacheRedisKit, type CacheRedisKit } from './redis-scripts.ts';
export { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
export { CacheTimeoutError } from './errors/cache-timeout.error.ts';
export { CacheQuotaError } from './errors/cache-quota.error.ts';
export { CacheConflictError } from './errors/cache-conflict.error.ts';
export { CacheServerError } from './errors/cache-server.error.ts';
export type { SecretDigest, SourceClosed, SourceOpened } from '@leyyo/core';
export type { CacheHook } from './hooks.ts';
export { CacheHost } from './host.ts';
export { cacheMetrics, type CacheMetrics, type CacheOp, type CacheResult } from './metrics.ts';

/**
 * @deprecated The cache base creates its metrics through `metricFactory` of `@leyyo/core` and takes no
 * factory any more; use `MetricBackend` of `@leyyo/core`. This alias goes away in the next release.
 */
export type MetricFactory = MetricBackend;
export { cache, type CachePool } from './pool.ts';
export {
  CacheSetup,
  CacheTopologySetup,
  type CacheFactory,
  type CacheSetupLeyyo,
} from './setup.ts';
