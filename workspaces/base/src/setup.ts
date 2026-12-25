import {
  attachGuard,
  type ConfigClass,
  type ConfigRef,
  connections,
  DeveloperError,
  HookSet,
  type HookTransport,
  setupChecks,
  sourceSettings,
  type TransportHookOptions,
} from '@leyyo/core';
import type { CacheHook } from './hooks.ts';
import type { CacheTopology } from './cache-topology.ts';
import { CACHE_DEFAULT_NAME, type CacheBase, type CacheSettings } from './base.ts';
import { cache } from './pool.ts';

// The pool with the methods the package uses itself.

/** Creates a connection from where its settings come from, its name and `.native(...)`. */
export type CacheFactory<D extends CacheBase, O extends object, C extends object, L> = (
  settings: CacheSettings<O, C>,
  name: string,
  native: L | undefined,
) => D;

/**
 * What only the packages of leyyo use of a setup (`nam.1.6`).
 * @internal
 */
export interface CacheSetupLeyyo<D extends CacheBase> {
  /**
   * Creates the connection without adding it to the pool, for a package that owns it: no
   * `attachGuard`, no name in `cache`; the package opens and closes it.
   * @throws {DeveloperError} `leyyo.cache.missing-options`, `leyyo.core.config.no-config`,
   * `leyyo.core.setup.attached`.
   */
  build(): D;
}

/**
 * The setup of a cache connection: `.configure(...)` (required), `.native(...)`, `.hook(...)`
 * and `.optional()` (optional), `.attach()` (optional). Each method but `.hook(...)` is called at most once; a setup
 * is attached once, and one left without `.attach()` is attached at the start. `L` is the type of
 * the library's own options.
 */
export class CacheSetup<D extends CacheBase, O extends object, C extends object = O, L = never> {
  private readonly _name: string;
  private readonly _create: CacheFactory<D, O, C, L>;
  private readonly _own: ConfigClass<C> | undefined;
  private _given: { readonly value: O | ConfigRef<C> } | undefined;
  private _native: { readonly value: L } | undefined;
  private _hooks: HookSet<CacheHook> | undefined;
  private _isUsed = false;
  private _isOptional = false;
  private _leyyo: CacheSetupLeyyo<D> | undefined;

  /**
   * Takes the name given to `create`, how the connection is made and the driver's own config
   * class (none for a driver without one).
   */
  constructor(
    name: string | undefined,
    create: CacheFactory<D, O, C, L>,
    own: ConfigClass<C> | undefined,
  ) {
    this._name = name ?? CACHE_DEFAULT_NAME;
    this._create = create;
    this._own = own;
    attachGuard.check({
      kind: 'cache',
      name: this._name,
      owner: '@leyyo/cache',
      skipCreator: true,
    });
    cache.$leyyo.track(this);
  }

  /**
   * The settings of the connection: its options (`{ url, prefix }`), or its config, read at
   * bootstrap from the environment and the config files: the FQN token (`CACHE_REDIS_CONFIG`), the
   * config class, or an arrow returning it. A connection named other than `main` reads
   * `<PREFIX>_<NAME>_*` (`CACHE_REDIS_SESSIONS_URL`).
   * @throws {DeveloperError} `leyyo.core.setup.repeated-option`, `leyyo.core.setup.attached`.
   */
  configure(value: O | ConfigRef<C>): this {
    this._assertOpen();
    this._assertOnce(this._given, 'configure');
    this._given = { value };
    return this;
  }

  /**
   * The library's own options, which no environment variable carries (TLS objects, timeouts of
   * the client). Leyyo's own settings win over them; the driver says which.
   * @throws {DeveloperError} `leyyo.core.setup.repeated-option`, `leyyo.core.setup.attached`.
   */
  native(options: L): this {
    this._assertOpen();
    this._assertOnce(this._native, 'native');
    this._native = { value: options };
    return this;
  }

  /**
   * Makes the connection optional: the application starts without it. When it cannot open, it is
   * logged once as down and tried again in the background; its operations fail at once with
   * `CacheUnavailableError` until it is back. Every connection is required otherwise, caches too.
   * @throws {DeveloperError} `leyyo.core.setup.repeated-option`, `leyyo.core.setup.attached`.
   */
  optional(): this {
    this._assertOpen();
    this._assertOnce(this._isOptional ? true : undefined, 'optional');
    this._isOptional = true;
    connections.markOptional('cache', this._name);
    return this;
  }

  /**
   * A hook of this cache only, told when it opens and closes: an object of `CacheHook`, or a
   * transport whose `send` takes the events on `cache.opened` and `cache.closed`. Unlike the
   * other methods it may be called several times; each call adds a hook. A cache with hooks of
   * its own sends only to them, not to those of `cache.hook(...)` or of every data source,
   * unless one of those was attached with `override` (`docs/hooks.md` of leyyo/common-mono,
   * section 1.1). With a `digestKey`, secrets of the config go out as digests. Only the
   * application attaches.
   * @throws {DeveloperError} `leyyo.core.setup.attached`, `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`.
   */
  hook(value: CacheHook | HookTransport, options?: TransportHookOptions): this {
    this._assertOpen();
    this._hooks ??= new HookSet<CacheHook>('cache', '@leyyo/cache');
    this._hooks.add(value, options);
    return this;
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.cache.missing-options` without
   * `.configure(...)`, `leyyo.core.config.no-config`, `leyyo.core.setup.attached`,
   * `leyyo.cache.duplicate-name` and the checks of the connection.
   */
  attach(): D {
    this._assertOpen();
    attachGuard.check({ kind: 'cache', name: this._name, owner: '@leyyo/cache' });
    const connection = this._build();
    cache.$leyyo.add(this, connection);
    return connection;
  }

  /**
   * The view of the setup for the packages of leyyo.
   * @internal
   */
  get $leyyo(): CacheSetupLeyyo<D> {
    this._leyyo ??= {
      build: () => {
        this._assertOpen();
        // Also when the build fails: the caller has the error, and the pool must not build this
        // connection of another area again and report it at its next read.
        try {
          return this._build();
        } finally {
          cache.$leyyo.untrack(this);
        }
      },
    };
    return this._leyyo;
  }

  /** Creates the connection from what the setup was given. */
  private _build(): D {
    if (this._given === undefined) {
      throw new DeveloperError(
        'leyyo.cache.missing-options',
        'A cache setup needs .configure(...) before .attach()',
        {
          name: this._name,
          method: 'configure',
          hint: 'A connection is built from its settings: the options themselves or the config section read at bootstrap.',
          fix: `Configure the "${this._name}" setup: .configure({ url, ... }) with the options or .configure(${setupChecks.configTokenOf(this._className)}) (the FQN of the driver's config).\nOr start with the static form: ${this._className}.named('${this._name}').configure(...).`,
        },
      );
    }
    const settings = sourceSettings.of(
      this._given.value,
      this._own,
      { area: 'cache', name: this._name },
      CACHE_DEFAULT_NAME,
    );
    const built = this._create(settings, this._name, this._native?.value);
    if (this._hooks !== undefined) {
      built.$leyyo.setHooks(this._hooks);
    }
    // Used only once built: a build that fails leaves the setup open, so the start reports
    // the real error, not `leyyo.core.setup.attached`.
    this._isUsed = true;
    return built;
  }

  private _assertOnce(value: unknown, method: string): void {
    setupChecks.once(value, method, {
      area: 'cache',
      name: this._name,
      className: this._className,
    });
  }

  /** The driver class this setup builds, for the examples of its errors (`Cache<Driver>` without a config, so a memory or third-party driver is never named after another one). */
  private get _className(): string {
    return setupChecks.classOf(this._own, 'Cache<Driver>');
  }

  private _assertOpen(): void {
    setupChecks.open(this._isUsed, { area: 'cache', name: this._name, className: this._className });
  }
}

/**
 * The setup of a cache whose servers may stand in more than one way (`CacheTopology`):
 * `.cluster()` or `.proxy()`, once; `standalone` without them.
 */
export class CacheTopologySetup<
  D extends CacheBase,
  O extends object,
  C extends object = O,
  L = never,
> extends CacheSetup<D, O, C, L> {
  private _topology: CacheTopology = 'standalone';

  /**
   * The servers are a Redis Cluster: the cluster client of the driver's library, the URL as its
   * first node.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  cluster(): this {
    return this._setTopology('cluster');
  }

  /**
   * The servers stand behind a proxy that shares the keys among them (Twemproxy): never `MULTI`,
   * and a command of several keys takes steps.
   * @throws {DeveloperError} `leyyo.cache.topology-repeated` when the topology is set already.
   */
  proxy(): this {
    return this._setTopology('proxy');
  }

  /**
   * The topology set in the setup.
   * @internal
   */
  get topology(): CacheTopology {
    return this._topology;
  }

  private _setTopology(topology: CacheTopology): this {
    if (this._topology !== 'standalone') {
      throw new DeveloperError('leyyo.cache.topology-repeated', 'The topology is set once', {
        topology: this._topology,
        given: topology,
        hint: 'A connection has one topology; .cluster() and .proxy() exclude each other.',
        fix: 'Keep one of them: .configure(...).cluster(), or .configure(...).proxy().',
      });
    }
    this._topology = topology;
    return this;
  }
}
