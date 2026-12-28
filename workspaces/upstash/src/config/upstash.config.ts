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

/** The FQN of `CacheUpstashConfig`, its token in `.configure(...)`. */
export const CACHE_UPSTASH_CONFIG = FQN.of('CacheUpstashConfig');

/** The options of an Upstash Redis cache connection. */
export interface CacheUpstashOptions extends CacheOptions {
  /** The REST URL of the database (`https://<name>.upstash.io`). */
  readonly url: string;
  /** The REST token of the database. */
  readonly token: string;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the URL
   * is `https://` unless the connection has `insecure: { reason }`. The reason is required in
   * `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of an Upstash Redis cache connection, `CACHE_UPSTASH_*`, read only when a connection
 * uses it (`.configure(CACHE_UPSTASH_CONFIG)`). The token is a secret, so there are no aliases
 * (`UPSTASH_REDIS_REST_*` of the Upstash SDK is not read).
 */
@Config(CACHE_UPSTASH_CONFIG, { prefix: 'CACHE_UPSTASH', onDemand: true })
export class CacheUpstashConfig implements CacheUpstashOptions {
  /** `CACHE_UPSTASH_URL`: the REST URL of the database. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `CACHE_UPSTASH_TOKEN`: the REST token of the database. */
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  token!: string;
  /** `CACHE_UPSTASH_PREFIX`: the prefix of every key; the service name when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  prefix: string | undefined;
  /**
   * `CACHE_UPSTASH_COMMAND_TIMEOUT_MS`: the longest wait for one command (one HTTP request), 2000
   * by default; `0` waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer')
  commandTimeoutMs = CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  /**
   * `CACHE_UPSTASH_EAGER`: the connection opens at start; off when missing (it opens on its first
   * command). `CACHE_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `CACHE_UPSTASH_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
