import './guard.ts';

export { CacheConnection, type CacheOptions } from './connection.ts';
export { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
export { CacheHost } from './host.ts';
export { cache, type CachePool } from './pool.ts';
export { CacheSetup, type CacheFactory, type CacheSetupOptions } from './setup.ts';
