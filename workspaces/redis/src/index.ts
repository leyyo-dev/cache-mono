import './guard.ts';

export {
  CACHE_REDIS_CONFIG,
  CacheRedisConfig,
  type CacheRedisOptions,
} from './config/redis.config.ts';
export { CacheRedis, CacheRedisSetup, type RedisClient, type RedisClusterClient } from './redis.ts';
// The only node-redis of the process; applications and other leyyo packages (the Redis driver of
// leyyo/pubsub-mono) import it from here.
export { createClient, createCluster, type RedisClusterOptions } from 'redis';
