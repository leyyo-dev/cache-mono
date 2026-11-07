import { BaseError, DeveloperError, systemInfo } from '@leyyo/core';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import { cacheMetrics, type CacheOp, type CacheResult } from './metrics.ts';

/** Leyyo options of a cache connection (`.cache(...)`), the same for every driver. */
export interface CacheOptions {
  /** Prefix of every key; the service name by default, so keys read `<service>:<key>`. */
  readonly prefix?: string;
}

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * A named connection to a cache server. Drivers extend it and implement the protected methods;
 * the public methods add the key prefix, check their input and turn every failure of the driver's
 * library into `CacheUnavailableError`.
 *
 * Values are strings: serializing is the caller's job. Writes always carry a TTL.
 */
export abstract class CacheConnection<N = unknown> {
  /** The name of the connection, unique among the cache connections of the process. */
  readonly name: string;
  /** The driver, e.g. `redis`. */
  readonly tech: string;
  /** Prefix of every key, without the trailing `:`. */
  readonly prefix: string;

  /**
   * Takes the driver, the name and the Leyyo options.
   * @throws {DeveloperError} `leyyo.cache.invalid-name`, `leyyo.cache.invalid-prefix`.
   */
  protected constructor(tech: string, name: string | undefined, options: CacheOptions = {}) {
    const given = name ?? 'default';
    if (!NAME.test(given)) {
      throw new DeveloperError(
        'leyyo.cache.invalid-name',
        'A cache connection name is kebab-case',
        { name: given },
      );
    }
    const prefix = options.prefix ?? systemInfo.serviceName;
    if (prefix === undefined || prefix === '' || prefix.endsWith(':')) {
      throw new DeveloperError(
        'leyyo.cache.invalid-prefix',
        'A cache prefix is not empty and has no trailing colon; without a service name, give one',
        { prefix },
      );
    }
    this.tech = tech;
    this.name = given;
    this.prefix = prefix;
  }

  /** The client of the driver's library, for what Leyyo does not offer. */
  abstract get native(): N;

  /** Whether the connection is open and commands can be sent. */
  abstract get isConnected(): boolean;

  /** Opens the connection; the lifecycle calls it at bootstrap. */
  abstract connect(): Promise<void>;

  /** Closes the connection; the lifecycle calls it at shutdown. */
  abstract close(): Promise<void>;

  /**
   * Answers when the server does; for health checks.
   * @throws {CacheUnavailableError} When it does not.
   */
  async ping(): Promise<void> {
    await this._call('ping', () => this.sendPing());
  }

  /** The value of a key, `undefined` when it is missing or expired. */
  async get(key: string): Promise<string | undefined> {
    const full = this._key(key);
    return this._run(
      'get',
      () => this.readOne(full),
      'get',
      (v) => (v === undefined ? { miss: 1 } : { hit: 1 }),
    );
  }

  /** The values of the keys, in their order; `undefined` for each missing one. */
  async getMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    if (keys.length === 0) {
      return [];
    }
    const full = keys.map((k) => this._key(k));
    return this._run(
      'getMany',
      () => this.readMany(full),
      'get-many',
      (values) => {
        const hit = values.filter((v) => v !== undefined).length;
        return { hit, miss: values.length - hit };
      },
    );
  }

  /** Writes a value with its TTL in one command. */
  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.setMany([[key, value]], ttlSeconds);
  }

  /** Writes several values, each with the same TTL. */
  async setMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    this._checkTtl(ttlSeconds);
    if (entries.length === 0) {
      return;
    }
    const full = entries.map(([k, v]): [string, string] => [this._key(k), v]);
    await this._run('setMany', () => this.writeMany(full, ttlSeconds), 'set');
  }

  /**
   * Writes the value unless the key was written or retired with a higher revision; returns whether
   * it was written. Keeps a read that loaded an old record from replacing a newer one.
   */
  async setIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    this._checkTtl(ttlSeconds);
    this._checkRevision(revision);
    const full = this._key(key);
    return this._run(
      'setIfNewer',
      () => this.writeIfNewer(full, value, revision, ttlSeconds),
      'set',
    );
  }

  /**
   * Removes the value but remembers the revision for the TTL, so `setIfNewer` refuses older ones;
   * used after the record was changed in the store.
   */
  async retire(key: string, revision: number, ttlSeconds: number): Promise<void> {
    this._checkTtl(ttlSeconds);
    this._checkRevision(revision);
    const full = this._key(key);
    await this._run('retire', () => this.writeRetired(full, revision, ttlSeconds), 'delete');
  }

  /** Removes the keys (and their remembered revisions); returns how many values existed. */
  async delete(keys: readonly string[]): Promise<number> {
    if (keys.length === 0) {
      return 0;
    }
    const full = keys.map((k) => this._key(k));
    return this._run('delete', () => this.remove(full), 'delete');
  }

  /** Adds members to the set of a key and sets the TTL of the set. */
  async addToSet(key: string, members: readonly string[], ttlSeconds: number): Promise<void> {
    this._checkTtl(ttlSeconds);
    if (members.length === 0) {
      return;
    }
    const full = this._key(key);
    await this._run('addToSet', () => this.addMembers(full, members, ttlSeconds), 'set');
  }

  /** The members of the set of a key; empty when it is missing. */
  async members(key: string): Promise<string[]> {
    const full = this._key(key);
    return this._run(
      'members',
      () => this.readMembers(full),
      'get',
      (m) => (m.length === 0 ? { miss: 1 } : { hit: 1 }),
    );
  }

  /** Sends a ping. */
  protected abstract sendPing(): Promise<void>;
  /** Reads a full key. */
  protected abstract readOne(key: string): Promise<string | undefined>;
  /** Reads full keys, keeping their order. */
  protected abstract readMany(keys: readonly string[]): Promise<(string | undefined)[]>;
  /** Writes full keys with a TTL. */
  protected abstract writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void>;
  /** Writes a full key unless its remembered revision is higher; atomically. */
  protected abstract writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean>;
  /** Removes a full key and remembers the higher of its revision and the given one; atomically. */
  protected abstract writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void>;
  /** Removes full keys and their remembered revisions; counts the values that existed. */
  protected abstract remove(keys: readonly string[]): Promise<number>;
  /** Adds members to the set of a full key and sets its TTL. */
  protected abstract addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void>;
  /** Reads the set of a full key. */
  protected abstract readMembers(key: string): Promise<string[]>;

  private _key(key: string): string {
    if (key === '') {
      throw new DeveloperError('leyyo.cache.invalid-key', 'A cache key is not empty');
    }
    return `${this.prefix}:${key}`;
  }

  private _checkTtl(ttlSeconds: number): void {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new DeveloperError(
        'leyyo.cache.invalid-ttl',
        'A cache TTL is a positive integer of seconds',
        { ttlSeconds },
      );
    }
  }

  private _checkRevision(revision: number): void {
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new DeveloperError(
        'leyyo.cache.invalid-revision',
        'A cache revision is a non-negative integer',
        { revision },
      );
    }
  }

  /**
   * Runs a call and measures it as `metric`: `read` tells the hits and misses of a read, a write
   * counts as `ok`, a failure as `error`.
   */
  private async _run<T>(
    op: string,
    call: () => Promise<T>,
    metric: CacheOp,
    read?: (value: T) => Partial<Record<CacheResult, number>>,
  ): Promise<T> {
    const startedAt = performance.now();
    let results: Partial<Record<CacheResult, number>> = { error: 1 };
    try {
      const value = await this._call(op, call);
      results = read?.(value) ?? { ok: 1 };
      return value;
    } finally {
      cacheMetrics.measured(this.name, metric, results, (performance.now() - startedAt) / 1000);
    }
  }

  private async _call<T>(op: string, call: () => Promise<T>): Promise<T> {
    if (!this.isConnected) {
      throw new CacheUnavailableError({ cache: this.name, op });
    }
    try {
      return await call();
    } catch (e) {
      if (e instanceof BaseError) {
        throw e;
      }
      throw CacheUnavailableError.from(e, { cache: this.name, op });
    }
  }
}
