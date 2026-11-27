/**
 * node-redis, for applications and other leyyo packages that need it (the Redis driver of
 * leyyo/pubsub-mono): `import { createClient } from '@leyyo/cache-redis/sdk'`. The only
 * node-redis of the process. Kept out of the main entry, so importing the driver loads no
 * node-redis; the driver loads it when a connection opens.
 */
export {
  createClient,
  createCluster,
  ErrorReply,
  SocketClosedUnexpectedlyError,
  type RedisClusterOptions,
} from 'redis';
