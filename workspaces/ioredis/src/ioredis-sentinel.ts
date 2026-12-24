import { DeveloperError, transportPolicy, type TransportTls } from '@leyyo/core';
import type { RedisOptions } from 'ioredis';
import type { CacheIoredisOptions } from './config/ioredis.config.ts';

/** An address, as ioredis gives and takes it. */
interface Address {
  readonly host: string;
  readonly port: number;
}

/** The options of ioredis Leyyo adds for a connection through sentinels. */
type SentinelOptions = Pick<
  RedisOptions,
  | 'failoverDetector'
  | 'sentinelCommandTimeout'
  | 'enableTLSForSentinelMode'
  | 'natMap'
  | 'updateSentinels'
>;

/** What a connection through sentinels is opened with. */
interface SentinelOpenOptions {
  /** The options of the connection: its URL (the credentials) and its exception. */
  readonly options: CacheIoredisOptions;
  /** The longest wait for one command, `0` without a limit. */
  readonly commandTimeoutMs: number;
  /** Told when the transport policy refuses the server the sentinels name. */
  readonly onRefused: (e: DeveloperError) => void;
}

/** The port of a sentinel without one, as in ioredis. */
const SENTINEL_PORT = 26379;

/**
 * Redis Sentinel of a cache connection, set up with ioredis's own options (`sentinels` and `name`
 * of `.native(...)`): ioredis asks the sentinels for the primary and connects to the address they
 * give, so of the URL only the user, the password, the database and `rediss:` count.
 */
export class IoredisSentinel {
  private readonly _sentinels: readonly string[];

  /**
   * The Sentinel setup of the options, `undefined` when they name no sentinels.
   * @throws {DeveloperError} `leyyo.cache.ioredis.sentinel-options`.
   */
  static of(name: string, library: RedisOptions): IoredisSentinel | undefined {
    // `null` is ioredis's own default, which its types leave out.
    return Array.isArray(library.sentinels) ? new IoredisSentinel(name, library) : undefined;
  }

  private constructor(
    private readonly _name: string,
    private readonly _library: RedisOptions,
  ) {
    const sentinels = _library.sentinels ?? [];
    const option =
      sentinels.length === 0 ? 'sentinels' : (_library.name ?? '') === '' ? 'name' : undefined;
    if (option !== undefined) {
      throw new DeveloperError(
        'leyyo.cache.ioredis.sentinel-options',
        `The Redis Sentinel setup of the cache connection "${_name}" has no ${option}`,
        {
          connection: _name,
          driver: 'ioredis',
          option,
          hint: 'ioredis finds the primary by asking the sentinels for its name; it needs the address of one sentinel at least and the name the sentinels monitor the primary under.',
          fix: "Give both: .native({ sentinels: [{ host, port }], name: 'mymaster' }); without Sentinel leave both out.",
        },
      );
    }
    this._sentinels = sentinels.map((s) =>
      this._addressOf({ host: s.host ?? '127.0.0.1', port: s.port ?? SENTINEL_PORT }),
    );
  }

  /**
   * Reports the connection to the transport policy before it opens: every sentinel, and the leg to
   * the servers, whose addresses only the sentinels know (`openOptions` checks those when they are
   * told). The URL is not checked: ioredis does not connect to it.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  checkTransport(options: CacheIoredisOptions): void {
    const tls = this._sentinelTls();
    for (const address of this._sentinels) {
      transportPolicy.check({
        kind: 'redis',
        name: this._name,
        address,
        tls,
        hasCredentials: this._library.sentinelPassword !== undefined,
        insecure: options.insecure,
        setting:
          'the options of the sentinels (.native({ sentinelTLS: {} }); a private CA: sentinelTLS: { ca }), or CACHE_IOREDIS_INSECURE_REASON',
      });
    }
    // Servers whose sentinels are elsewhere are elsewhere too: refused at the start, not when the
    // connection opens.
    const away = this._sentinels.find((a) => !transportPolicy.isLoopback(a));
    if (tls === 'verified' && away !== undefined) {
      this._checkServer(away, options);
    }
  }

  /**
   * The options ioredis needs besides the given ones; a given value wins, except where the
   * transport policy needs its own.
   * - `failoverDetector`: ioredis listens to the sentinels and leaves the old primary when they tell
   *   the switch; without it an idle connection stays on a frozen primary, and every connection on
   *   one that an ordered failover left alive and writable.
   * - `sentinelCommandTimeout`: ioredis has none; a sentinel that takes the connection and never
   *   answers would hold the connect for good instead of leaving it to the next one.
   * - `enableTLSForSentinelMode`: without it ioredis goes to the servers in plain text although
   *   `tls` or `rediss:` is given.
   * - `natMap` and `updateSentinels`, for a connection without verified TLS: see `_guard`.
   */
  openOptions({ options, commandTimeoutMs, onRefused }: SentinelOpenOptions): SentinelOptions {
    const timeout =
      this._library.sentinelCommandTimeout ?? (commandTimeoutMs > 0 ? commandTimeoutMs : undefined);
    return {
      failoverDetector: this._library.failoverDetector ?? true,
      ...(timeout === undefined ? {} : { sentinelCommandTimeout: timeout }),
      enableTLSForSentinelMode: this._isServerTls(options),
      ...this._guard(options, onRefused),
    };
  }

  /**
   * The sentinels tell two kinds of addresses, and ioredis passes both through `natMap` before it
   * connects: the server, checked here by the transport policy, and the other sentinels. Those
   * would get the password of the sentinels unchecked, so without verified TLS on both legs only
   * the sentinels of the setup are used (`updateSentinels: false`), unless the connection states a
   * reason, which covers all of it.
   */
  private _guard(
    options: CacheIoredisOptions,
    onRefused: (e: DeveloperError) => void,
  ): SentinelOptions {
    const isServerVerified = this._serverTls(options) === 'verified';
    if (isServerVerified && this._sentinelTls() === 'verified') {
      return {};
    }
    const hasReason = (options.insecure?.reason ?? '').trim() !== '';
    const { natMap } = this._library;
    return {
      ...(hasReason ? {} : { updateSentinels: false }),
      ...(isServerVerified
        ? {}
        : {
            natMap: (key: string) => {
              const mapped = typeof natMap === 'function' ? natMap(key) : natMap?.[key];
              try {
                this._checkServer(mapped == null ? key : this._addressOf(mapped), options);
              } catch (e) {
                if (e instanceof DeveloperError) {
                  onRefused(e);
                }
                throw e;
              }
              return mapped ?? null;
            },
          }),
    };
  }

  /** Reports a server to the transport policy. */
  private _checkServer(address: string, options: CacheIoredisOptions): void {
    transportPolicy.check({
      kind: 'redis',
      name: this._name,
      address,
      tls: this._serverTls(options),
      hasCredentials:
        /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(options.url) ||
        this._library.password !== undefined,
      insecure: options.insecure,
      setting:
        'the options of the servers behind the sentinels (a rediss:// CACHE_IOREDIS_URL or .native({ tls: {} }); a private CA: tls: { ca }), or CACHE_IOREDIS_INSECURE_REASON',
    });
  }

  private _isServerTls(options: CacheIoredisOptions): boolean {
    const hasTls = /^rediss:/i.test(options.url) || this._library.tls !== undefined;
    return hasTls && (this._library.enableTLSForSentinelMode ?? true);
  }

  private _serverTls(options: CacheIoredisOptions): TransportTls {
    return this._isServerTls(options)
      ? this._library.tls?.rejectUnauthorized === false
        ? 'unverified'
        : 'verified'
      : 'none';
  }

  private _sentinelTls(): TransportTls {
    const tls = this._library.sentinelTLS;
    return tls === undefined
      ? 'none'
      : tls.rejectUnauthorized === false
        ? 'unverified'
        : 'verified';
  }

  /** `host:port`, an IPv6 host in brackets. */
  private _addressOf({ host, port }: Address): string {
    return `${host.includes(':') ? `[${host}]` : host}:${String(port)}`;
  }
}
