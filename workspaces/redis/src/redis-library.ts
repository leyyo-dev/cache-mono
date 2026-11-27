import type * as NodeRedis from 'redis';

/**
 * The module of node-redis (`redis`), loaded on its first use (when a connection opens): an
 * application whose connection never opens never loads it.
 */
interface RedisLibrary {
  /** `redis`, loaded once; concurrent calls share the load. */
  load(): Promise<typeof NodeRedis>;
  /**
   * `redis` once `load` has ended, for the synchronous checks of its errors (a client exists only
   * after the load); `undefined` before.
   */
  readonly loaded: typeof NodeRedis | undefined;
}

class RedisLibraryImpl implements RedisLibrary {
  private _module: Promise<typeof NodeRedis> | undefined;
  private _loaded: typeof NodeRedis | undefined;

  load(): Promise<typeof NodeRedis> {
    this._module ??= import('redis').then((m) => {
      this._loaded = m;
      return m;
    });
    return this._module;
  }

  get loaded(): typeof NodeRedis | undefined {
    return this._loaded;
  }
}

/** The module of node-redis, loaded on its first use. */
export const redisLibrary: RedisLibrary = new RedisLibraryImpl();
