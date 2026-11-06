import './guard.ts';

export { MemcachedConfig } from './config/memcached.config.ts';
export {
  MemcachedCache,
  MemcachedSetup,
  type MemcachedOptions,
  type MemcachedSetupOptions,
} from './memcached.ts';
// The only memcache-client of the process; applications import it from here.
export { MemcacheClient, type MemcacheClientOptions } from 'memcache-client';
