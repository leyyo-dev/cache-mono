/**
 * ioredis, for applications and other leyyo packages that need it (the BullMQ driver of
 * leyyo/queue-mono): `import { Redis } from '@leyyo/cache-ioredis/sdk'`. The only ioredis of the
 * process. Kept out of the main entry, so importing the driver loads no ioredis; the driver loads
 * it when a connection opens.
 */
export { Redis, type RedisOptions } from 'ioredis';
