import { Config, Field, Sealed, Secret } from '@leyyo/core';
import { CACHE_DEFAULT_COMMAND_TIMEOUT_MS, type CacheOptions } from '@leyyo/cache';

/** The FQN of `CacheRedisConfig`, its token in `.configure(...)`. */
export const CACHE_REDIS_CONFIG = 'leyyo.cache.redis.CacheRedisConfig';

/** The options of a Redis cache connection. */
export interface CacheRedisOptions extends CacheOptions {
  /** `redis://user:password@host:6379/0`. */
  readonly url: string;
}

/**
 * The config of a Redis cache connection, `CACHE_REDIS_*`, read only when a connection uses it
 * (`.configure(CACHE_REDIS_CONFIG)`). node-redis reads no environment variable of its own, and the
 * URL is a secret (it may hold a password), so there are no aliases.
 */
@Config(CACHE_REDIS_CONFIG, { prefix: 'CACHE_REDIS', onDemand: true })
export class CacheRedisConfig implements CacheRedisOptions {
  /** `CACHE_REDIS_URL`: `redis://user:password@host:6379/0`. */
  @Field('leyyo.core.PlainText') @Secret() @Sealed() url!: string;
  /** `CACHE_REDIS_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('leyyo.core.PlainText | undefined') @Sealed() prefix: string | undefined;
  /**
   * `CACHE_REDIS_COMMAND_TIMEOUT_MS`: the longest wait for one command, 2000 by default; `0`
   * waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer') commandTimeoutMs = CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  /**
   * `CACHE_REDIS_EAGER`: the connection opens at start; off when missing (it opens on its first
   * command). `CACHE_EAGER` wins over it.
   */
  @Field('boolean | undefined') eager: boolean | undefined;
}
