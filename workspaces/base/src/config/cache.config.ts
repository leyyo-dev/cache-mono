import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `CacheConfig`. */
export const CACHE_CONFIG = FQN.of('CacheConfig');

/**
 * The settings of every cache connection of the process, `CACHE_*`: operations force the open at
 * start without code. It wins over the same key of a connection's own config
 * (`CACHE_REDIS_EAGER`) and over its `.configure(...)`.
 */
@Config(CACHE_CONFIG, { prefix: 'CACHE' })
export class CacheConfig {
  /**
   * `CACHE_EAGER`: every cache connection opens at start; when unset each connection's own
   * `eager` decides (off by default, on for the memory cache: a connection opens on its first
   * command).
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
