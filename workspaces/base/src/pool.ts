import { DeveloperError, type HookTransport, type HookAddOptions, testResets } from '@leyyo/core';
import { CACHE_DEFAULT_NAME, type CacheBase } from './base.ts';
import { cacheHooks, type CacheHook } from './hooks.ts';

/** The cache connections of the process, by name. */
export interface CachePool {
  /**
   * The connection of the name (`main` when none is given).
   * @throws {DeveloperError} `leyyo.cache.not-found` when there is none.
   */
  get(name?: string): CacheBase;
  /** The connection of the name, or `undefined`. */
  find(name?: string): CacheBase | undefined;
  /** Every connection, in the order they were attached. */
  list(): CacheBase[];
  /**
   * Attaches a hook, told when a connection opens and closes: an object of `CacheHook`, or a
   * transport whose `send` takes the events on `cache.opened` and `cache.closed`. With a
   * `digestKey`, secrets of the config (`@Secret()`) go out as digests; without it they are left
   * out. A cache with hooks of its own (`.hook(...)` of its setup) skips this one,
   * unless it was attached with `override`, which replaces them. Only the application attaches.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`.
   */
  hook(hook: CacheHook | HookTransport, options?: HookAddOptions): void;
  /** Only for tests: forgets every connection, setup and hook without closing them. */
  $testReset(): void;
  /**
   * Members only leyyo packages use.
   * @internal
   */
  readonly $leyyo: CachePoolLeyyo;
}

/**
 * The members of `CachePool` only leyyo packages use: its `$leyyo` view.
 * @internal
 */
interface CachePoolLeyyo {
  /** Remembers a setup until it is attached. */
  track(setup: object): void;

  /** Forgets a setup that was built outside the pool (`CacheSetup.$leyyo.build()`). */
  untrack(setup: object): void;

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.cache.duplicate-name`.
   */
  add(setup: object, connection: CacheBase): void;

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  verify(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
class CachePoolImpl implements CachePool {
  private _view: CachePoolLeyyo | undefined;

  /**
   * Members only leyyo packages use.
   * @internal
   */
  get $leyyo(): CachePoolLeyyo {
    this._view ??= {
      track: (setup) => {
        this._track(setup);
      },
      untrack: (setup) => {
        this._untrack(setup);
      },
      add: (setup, connection) => {
        this._add(setup, connection);
      },
      verify: () => {
        this._verify();
      },
    };
    return this._view;
  }

  private readonly _connections = new Map<string, CacheBase>();
  private readonly _pending = new Set<object>();

  get(name = CACHE_DEFAULT_NAME): CacheBase {
    const found = this._connections.get(name);
    if (found === undefined) {
      throw new DeveloperError('leyyo.cache.not-found', 'No cache connection of this name', {
        name,
        hint: 'cache.get(name) returns only a connection whose setup was created; none has this name.',
        fix: `Set up the connection at startup, e.g. CacheRedis.named('${name}').configure(...) (CacheRedis.configure(...) for main), check the name, or use cache.find(name) when it is optional.`,
      });
    }
    return found;
  }

  find(name = CACHE_DEFAULT_NAME): CacheBase | undefined {
    return this._connections.get(name);
  }

  list(): CacheBase[] {
    return [...this._connections.values()];
  }

  hook(hook: CacheHook | HookTransport, options?: HookAddOptions): void {
    cacheHooks.add(hook, options);
  }

  $testReset(): void {
    this._connections.clear();
    this._pending.clear();
    cacheHooks.$testReset();
  }

  /** Remembers a setup until it is attached. */
  private _track(setup: object): void {
    this._pending.add(setup);
  }

  /** Forgets a setup that was built outside the pool (`CacheSetup.$leyyo.build()`). */
  private _untrack(setup: object): void {
    this._pending.delete(setup);
  }

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.cache.duplicate-name`.
   */
  private _add(setup: object, connection: CacheBase): void {
    this._pending.delete(setup);
    if (this._connections.has(connection.name)) {
      throw new DeveloperError(
        'leyyo.cache.duplicate-name',
        'A cache connection of this name is already attached',
        {
          name: connection.name,
          hint: 'Connections are found by their names; two with the same name could not be told apart.',
          fix: `Set up "${connection.name}" once, or give the second setup another name: CacheRedis.named('other-name').configure(...).`,
        },
      );
    }
    this._connections.set(connection.name, connection);
  }

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  private _verify(): void {
    for (const setup of [...this._pending]) {
      (setup as { attach(): unknown }).attach();
    }
  }
}

/** The cache connections of the process: `cache.get('main')`. */
export const cache: CachePool = new CachePoolImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.cache.cache', () => {
  cache.$testReset();
});
