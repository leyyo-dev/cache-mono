import { Config, Field, Secret } from '@leyyo/core';

/**
 * Settings of the Redis connection (`REDIS_*`). The URL may also be given in code through
 * `.redis({ url })`; a second connection reads its own section (`forkConfig`) and passes it there.
 */
@Config('leyyo.cache.redis.RedisConfig', { prefix: 'REDIS' })
export class RedisConfig {
  /** `redis://user:password@host:6379/0` (`REDIS_URL`). */
  @Field('text | undefined') @Secret() url: string | undefined;
}
