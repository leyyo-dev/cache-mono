import { attachGuard, DeveloperError } from '@leyyo/core';
import type { CacheConnection, CacheOptions } from './connection.ts';
import { cache, type CachePoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const cachePool = cache as CachePoolImpl;

/** Options a cache setup collects, by setup method. */
export interface CacheSetupOptions {
  readonly cache?: CacheOptions;
}

/** Creates the connection from the collected options; a driver passes a closure over its constructor. */
export type CacheFactory<C extends CacheConnection, O extends CacheSetupOptions> = (
  options: Readonly<Partial<O>>,
  name: string | undefined,
) => C;

/**
 * The setup of a cache connection: `.cache(...)`, the driver's own method, `.attach()`. Each
 * method is called at most once; a setup is attached once, and one never attached stops the start.
 */
export class CacheSetup<
  C extends CacheConnection,
  O extends CacheSetupOptions = CacheSetupOptions,
> {
  private readonly _name: string | undefined;
  private readonly _create: CacheFactory<C, O>;
  private readonly _options: Partial<O> = {};
  private _isUsed = false;

  /** Takes the name given to `create` and how the connection is made. */
  constructor(name: string | undefined, create: CacheFactory<C, O>) {
    this._name = name;
    this._create = create;
    cachePool.track(this);
  }

  /** The Leyyo options every cache connection takes. */
  cache(options: CacheOptions): this {
    return this.set('cache', options);
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.cache.attached`, `leyyo.cache.duplicate-name` and the checks
   * of the connection.
   */
  attach(): C {
    this._assertOpen();
    attachGuard.check({ kind: 'cache', name: this._name ?? 'default', owner: '@leyyo/cache' });
    this._isUsed = true;
    const connection = this._create(this._options, this._name);
    cachePool.add(this, connection);
    return connection;
  }

  /**
   * Stores the options of one setup method.
   * @throws {DeveloperError} `leyyo.cache.repeated-option`, `leyyo.cache.attached`.
   */
  protected set<K extends keyof O>(key: K, value: O[K]): this {
    this._assertOpen();
    if (Object.hasOwn(this._options, key)) {
      throw new DeveloperError(
        'leyyo.cache.repeated-option',
        `.${String(key)}() can be called once on a cache setup`,
        { method: String(key) },
      );
    }
    this._options[key] = value;
    return this;
  }

  private _assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.cache.attached',
        'This cache setup is already attached; create a new one',
      );
    }
  }
}
