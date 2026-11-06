import './guard.ts';

export { RedisConfig } from './config/redis.config.ts';
export { RedisCache, RedisSetup, type RedisClient, type RedisSetupOptions } from './redis.ts';
// The only node-redis of the process; applications import it from here.
export { createClient } from 'redis';
