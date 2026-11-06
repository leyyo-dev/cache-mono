import './guard.ts';

export { IoRedisConfig } from './config/ioredis.config.ts';
export {
  IoRedisCache,
  IoRedisSetup,
  type IoRedisOptions,
  type IoRedisSetupOptions,
} from './ioredis.ts';
// The only ioredis of the process; applications import it from here.
export { Redis, type RedisOptions } from 'ioredis';
