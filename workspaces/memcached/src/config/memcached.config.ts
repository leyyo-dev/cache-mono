import { Config, Field, Sealed } from '@leyyo/core';
import type { CacheOptions } from '@leyyo/cache';

/** The FQN of `CacheMemcachedConfig`, its token in `.configure(...)`. */
export const CACHE_MEMCACHED_CONFIG = 'leyyo.cache.memcached.CacheMemcachedConfig';

/** The options of a Memcached cache connection. */
export interface CacheMemcachedOptions extends CacheOptions {
  /** `host:port`. */
  readonly server: string;
}

/**
 * The config of a Memcached cache connection, `CACHE_MEMCACHED_*`, read only when a connection uses
 * it (`.configure(CACHE_MEMCACHED_CONFIG)`). memcache-client reads no environment variable of its
 * own, so there are no aliases.
 */
@Config(CACHE_MEMCACHED_CONFIG, { prefix: 'CACHE_MEMCACHED', onDemand: true })
export class CacheMemcachedConfig implements CacheMemcachedOptions {
  /** `CACHE_MEMCACHED_SERVER`: `host:port`. */
  @Field('text') @Sealed() server!: string;
  /** `CACHE_MEMCACHED_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('text | undefined') @Sealed() prefix: string | undefined;
}
