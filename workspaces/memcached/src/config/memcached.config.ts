import { Config, Field } from '@leyyo/core';

/**
 * Settings of the Memcached connection (`MEMCACHED_*`). The server may also be given in code
 * through `.memcached({ server })`; a second connection reads its own section (`forkConfig`) and
 * passes it there.
 */
@Config('leyyo.cache.memcached.MemcachedConfig', { prefix: 'MEMCACHED' })
export class MemcachedConfig {
  /** `host:port` (`MEMCACHED_SERVER`). */
  @Field('text | undefined') server: string | undefined;
}
