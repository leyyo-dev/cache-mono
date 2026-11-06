import { Config, Field, Secret } from '@leyyo/core';

/**
 * Settings of the ioredis connection (`IOREDIS_*`). A prefix of its own, so `@leyyo/cache-redis`
 * (`REDIS_*`) can be loaded in the same process. The URL may also be given in code through
 * `.ioredis({ url })`; a second connection reads its own section (`forkConfig`) and passes it there.
 */
@Config('leyyo.cache.ioredis.IoRedisConfig', { prefix: 'IOREDIS' })
export class IoRedisConfig {
  /** `redis://user:password@host:6379/0` (`IOREDIS_URL`). */
  @Field('text | undefined') @Secret() url: string | undefined;
}
