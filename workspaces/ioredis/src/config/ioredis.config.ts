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

/** The FQN of `CacheIoredisConfig`, its token in `.configure(...)`. */
export const CACHE_IOREDIS_CONFIG = FQN.of('CacheIoredisConfig');

/** The options of an ioredis cache connection. */
export interface CacheIoredisOptions extends CacheOptions {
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
 * The config of an ioredis cache connection, `CACHE_IOREDIS_*`, read only when a connection uses it
 * (`.configure(CACHE_IOREDIS_CONFIG)`). ioredis reads no environment variable of its own, and the
 * URL is a secret (it may hold a password), so there are no aliases.
 */
@Config(CACHE_IOREDIS_CONFIG, { prefix: 'CACHE_IOREDIS', onDemand: true })
export class CacheIoredisConfig implements CacheIoredisOptions {
  /** `CACHE_IOREDIS_URL`: `rediss://user:password@host:6379/0`. */
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  url!: string;
  /** `CACHE_IOREDIS_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /**
   * `CACHE_IOREDIS_COMMAND_TIMEOUT_MS`: the longest wait for one command, 2000 by default; `0`
   * waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer')
  commandTimeoutMs = CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  /**
   * `CACHE_IOREDIS_EAGER`: the connection opens at start; off when missing (it opens on its first
   * command). `CACHE_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `CACHE_IOREDIS_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
