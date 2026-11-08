import './guard.ts';

export {
  CACHE_IOREDIS_CONFIG,
  CacheIoredisConfig,
  type CacheIoredisOptions,
} from './config/ioredis.config.ts';
export { CacheIoredis, CacheIoredisSetup } from './ioredis.ts';
// The only ioredis of the process; applications import it from here.
export { Redis, type RedisOptions } from 'ioredis';
