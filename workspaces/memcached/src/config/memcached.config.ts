import {
  Config,
  Field,
  Sealed,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { CACHE_DEFAULT_COMMAND_TIMEOUT_MS, type CacheOptions } from '@leyyo/cache';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `CacheMemcachedConfig`, its token in `.configure(...)`. */
export const CACHE_MEMCACHED_CONFIG = FQN.of('CacheMemcachedConfig');

/** The options of a Memcached cache connection. */
export interface CacheMemcachedOptions extends CacheOptions {
  /** `host:port`. */
  readonly server: string;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * connection goes with TLS and the certificate verified (`.native({ tls: { ca } })`) unless it
   * has `insecure: { reason }`, which lets a plain or unverified connection through.
   * The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Memcached cache connection, `CACHE_MEMCACHED_*`, read only when a connection uses
 * it (`.configure(CACHE_MEMCACHED_CONFIG)`). memcache-client reads no environment variable of its
 * own, so there are no aliases.
 */
@Config(CACHE_MEMCACHED_CONFIG, { prefix: 'CACHE_MEMCACHED', onDemand: true })
export class CacheMemcachedConfig implements CacheMemcachedOptions {
  /** `CACHE_MEMCACHED_SERVER`: `host:port`. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  server!: string;
  /** `CACHE_MEMCACHED_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /**
   * `CACHE_MEMCACHED_COMMAND_TIMEOUT_MS`: the longest wait for one command, 2000 by default; `0`
   * waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer')
  commandTimeoutMs = CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  /**
   * `CACHE_MEMCACHED_EAGER`: the connection opens at start; off when missing (it opens on its first
   * command). `CACHE_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `CACHE_MEMCACHED_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
