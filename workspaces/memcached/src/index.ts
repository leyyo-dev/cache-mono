import './guard.ts';

export {
  CACHE_MEMCACHED_CONFIG,
  CacheMemcachedConfig,
  type CacheMemcachedOptions,
} from './config/memcached.config.ts';
export { CacheMemcached, CacheMemcachedSetup, type CacheMemcachedNative } from './memcached.ts';
// The only memcache-client of the process; applications import it from here.
export { MemcacheClient, type MemcacheClientOptions } from 'memcache-client';
