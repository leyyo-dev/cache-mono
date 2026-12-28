import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { CACHE_DEFAULT_COMMAND_TIMEOUT_MS, type CacheOptions } from '@leyyo/cache';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `CacheRedisConfig`, its token in `.configure(...)`. */
export const CACHE_REDIS_CONFIG = FQN.of('CacheRedisConfig');

/** The options of a Redis cache connection. */
export interface CacheRedisOptions extends CacheOptions {
  /** `rediss://user:password@host:6379/0` (`redis://` on loopback only, or with `insecure`). */
  readonly url: string;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` must be `rediss://` with the certificate verified unless the connection has
   * `insecure: { reason }`, which lets `redis://` or `rejectUnauthorized: false` through.
   * The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Redis cache connection, `CACHE_REDIS_*`, read only when a connection uses it
 * (`.configure(CACHE_REDIS_CONFIG)`). node-redis reads no environment variable of its own, and the
 * URL is a secret (it may hold a password), so there are no aliases.
 */
@Config(CACHE_REDIS_CONFIG, { prefix: 'CACHE_REDIS', onDemand: true })
export class CacheRedisConfig implements CacheRedisOptions {
  /** `CACHE_REDIS_URL`: `rediss://user:password@host:6379/0`. */
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  url!: string;
  /** `CACHE_REDIS_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /**
   * `CACHE_REDIS_COMMAND_TIMEOUT_MS`: the longest wait for one command, 2000 by default; `0`
   * waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer')
  commandTimeoutMs = CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  /**
   * `CACHE_REDIS_EAGER`: the connection opens at start; off when missing (it opens on its first
   * command). `CACHE_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `CACHE_REDIS_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
