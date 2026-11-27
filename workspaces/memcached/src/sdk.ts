/**
 * memcache-client, for applications that need it:
 * `import { MemcacheClient } from '@leyyo/cache-memcached/sdk'`. The only memcache-client of the
 * process. Kept out of the main entry, so importing the driver loads no memcache-client; the
 * driver loads it when a connection opens.
 */
export { MemcacheClient, type MemcacheClientOptions } from 'memcache-client';
