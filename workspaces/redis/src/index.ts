import './guard.ts';

export { RedisConfig } from './config/redis.config.ts';
export {
  RedisCache,
  RedisSetup,
  type RedisClient,
  type RedisClusterClient,
  type RedisSetupOptions,
} from './redis.ts';
// The only node-redis of the process; applications and other leyyo packages (the Redis driver of
// leyyo/pubsub-mono) import it from here.
export { createClient, createCluster, type RedisClusterOptions } from 'redis';
