import {
  BaseError,
  closing,
  config,
  type ConnectionDirection,
  connections,
  DeveloperError,
  logger,
  sourceHookTool,
  sourceSettings,
  systemInfo,
  timeLimits,
  type SourceSettings,
  type HookSet,
} from '@leyyo/core';
import type { CacheConnectionScope } from './cache-connection-scope.ts';
import type { CacheTopology } from './cache-topology.ts';
import { CacheConfig } from './config/cache.config.ts';
import type { CacheConflictError } from './errors/cache-conflict.error.ts';
import type { CacheQuotaError } from './errors/cache-quota.error.ts';
import type { CacheServerError } from './errors/cache-server.error.ts';
import { CacheTimeoutError } from './errors/cache-timeout.error.ts';
import { CacheUnavailableError } from './errors/cache-unavailable.error.ts';
import { cacheHooks, type CacheHook } from './hooks.ts';
import { cacheMetrics, type CacheOp, type CacheResult } from './metrics.ts';
import { FQN } from './leyyo/namespace.ts';

/** The options every cache driver's options extend. */
export interface CacheOptions {
  /** Prefix of every key; the service name by default, so keys read `<service>:<key>`. */
  readonly prefix?: string | undefined;
  /**
   * The longest wait for one command, in milliseconds: a command without an answer by then fails
   * with `CacheTimeoutError` (504), which cache-aside reads as a miss, so a lost server (a socket
   * left half-open) never holds a request. `0` waits without a limit.
   * `CACHE_DEFAULT_COMMAND_TIMEOUT_MS` (2000) when missing.
   */
  readonly commandTimeoutMs?: number | undefined;
  /**
   * Whether the connection opens at start. Off by default (on for the memory cache): a cache
   * connection opens on its first command, so its driver loads its library and connects only
   * then, and a wrong secret shows there. Its config is still read and checked at start.
   * `CACHE_EAGER` wins over it.
   */
  readonly eager?: boolean | undefined;
  /**
   * How long the client of the connection lives: `process` (default), one client for the process;
   * `request`, one client per request, only on a driver that runs per request
   * (`connectionScopes`), else a developer error (`leyyo.cache.unsupported-scope`). Given in code
   * only: no driver config reads it, as it follows the runtime, not the deployment.
   * It never opens at start: with `eager: true` or `CACHE_EAGER=true` the request scope is a
   * developer error (`leyyo.cache.eager-request`).
   */
  readonly connectionScope?: CacheConnectionScope | undefined;
}

/**
 * The default of `commandTimeoutMs`: 2 seconds. A cache answers in a millisecond or two; the
 * ceiling only stops waiting forever and leaves room for a busy server.
 */
export const CACHE_DEFAULT_COMMAND_TIMEOUT_MS = 2000;

/** The longest wait a Node.js timer takes; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** The scopes of a driver that opens one client for the process. */
const PROCESS_SCOPE: readonly CacheConnectionScope[] = Object.freeze(['process']);

/** The TTL of a reference set written again by `removeMembers` (its own TTL is not known). */
const REF_TTL_SECONDS = 600;

/** The reference of a target key: `<head>:@:<id>` → `<head>:$:<id>`; `undefined` otherwise. */
function refOf(target: string): string | undefined {
  const at = target.lastIndexOf(':@:');
  return at < 0 ? undefined : `${target.slice(0, at)}:$:${target.slice(at + 3)}`;
}

/** The name of a connection created without one. */
export const CACHE_DEFAULT_NAME = 'main';

/**
 * One of the error classes of the package; a driver maps the errors of its library to them
 * (`errorClassOf`). Only `CacheUnavailableError` marks a connection down (`dsr.10.1`).
 */
export type CacheErrorClass =
  | typeof CacheUnavailableError
  | typeof CacheTimeoutError
  | typeof CacheQuotaError
  | typeof CacheConflictError
  | typeof CacheServerError;

const log = logger.named(FQN.of('CacheBase'));

/**
 * Where a connection takes its settings from, given by its setup: the options themselves, or the
 * config section to read them from at bootstrap (`SourceSettings` of `@leyyo/core`).
 */
export type CacheSettings<O extends object, C extends object> = SourceSettings<O, C>;

/**
 * What only the packages of leyyo use of a connection (`nam.1.6`), e.g. a package that shares an
 * attached connection.
 * @internal
 */
export interface CacheBaseLeyyo<O> {
  /** The options of the connection, read from its config on the first call (after the load). */
  options(): O;
  /** What `.native(...)` gave the driver; `undefined` without it. */
  readonly library: unknown;
  /**
   * Whether the connection opens at start: `CACHE_EAGER`, else its own `eager`, else the default
   * of its driver (`defaultEager`). Reads its options (after the config load).
   */
  isEager(): boolean;
  /**
   * Gives the cache the hooks of its own (`.hook(...)` of its setup); its setup calls it
   * before it opens.
   */
  setHooks(own: HookSet<CacheHook>): void;
}

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * A named connection to a cache server. Drivers extend it and implement the protected methods;
 * the public methods add the key prefix, check their input and turn the failures of the driver's
 * library into the error classes of the package: an answer of the server into `CacheQuotaError`,
 * `CacheConflictError` or `CacheServerError` (`errorClassOf`), a command without an answer in time
 * into `CacheTimeoutError`, and any other failure (a lost connection) into `CacheUnavailableError`,
 * the only one that marks the connection down.
 *
 * Values are strings: serializing is the caller's job. Writes always carry a TTL.
 */
export abstract class CacheBase<
  N = unknown,
  O extends CacheOptions = CacheOptions,
  C extends object = O,
> {
  /**
   * The setup of the connection `main`, configured: `{Driver}.configure({ ... })`. The steps after
   * it (`.native(...)`, `.hook(...)`) chain; `.attach()` is optional: it builds the connection there
   * and returns it, else the connection is built when the application starts.
   */
  static configure<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    value: Parameters<S['configure']>[0],
  ): S {
    return this.create().configure(value);
  }

  /** The setup of a connection with a name, configured next: `{Driver}.named('reports').configure({ ... })`. */
  static named<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    name: string,
  ): Pick<S, 'configure'> {
    const setup = this.create(name);
    return { configure: (value) => setup.configure(value) };
  }

  /**
   * What the driver does with its server: `outbound` for a cache (it only sends commands), so a
   * connection opens on its first command unless it is eager. Read by `CacheHost` to decide when
   * the connection opens (`connections.start` of `@leyyo/core`).
   */
  static direction: ConnectionDirection = 'outbound';

  /**
   * Whether a connection of the driver opens at start when neither its own `eager` (option or
   * key) nor `CACHE_EAGER` says: off, so it opens on its first command. The memory cache says
   * `true`: it loads no library and opens nothing real, so its `native` reads right after the
   * start; `eager: false` still makes it open on its first command.
   */
  static defaultEager = false;

  /** The name of the connection, unique among the cache connections of the process. */
  readonly name: string;
  /** The driver, e.g. `redis`. */
  /**
   * How its servers stand (`.cluster()`, `.proxy()` of a Redis setup): outside `standalone` the
   * commands that touch several keys take steps, since those keys may live on other servers.
   */
  readonly topology: CacheTopology;
  readonly tech: string;
  private readonly _settings: CacheSettings<O, C>;
  private readonly _libraryGiven: unknown;
  private _resolved: O | undefined;
  private _prefix: string | undefined;
  private _leyyo: CacheBaseLeyyo<O> | undefined;
  private _openedAt: number | undefined;
  /** The open in flight, so a second `connect` shares it and `close` waits for it. */
  private _connecting: Promise<void> | undefined;
  private _connectAbort: AbortController | undefined;
  private _closing: Promise<void> | undefined;
  private _shutting: Promise<void> | undefined;
  /**
   * Raised when a close gives up on an open or a shutdown of the library; work of an older
   * generation that settles late never touches the state of a newer connection.
   */
  private _generation = 0;
  private _ownHooks: HookSet<CacheHook> | undefined;

  /**
   * Takes the driver, the name, where the settings come from and what `.native(...)` gave. Options
   * given in code are checked here; a config when it is read.
   * @throws {DeveloperError} `leyyo.cache.invalid-name`, `leyyo.cache.invalid-prefix`,
   * `leyyo.cache.invalid-command-timeout`, `leyyo.cache.unsupported-scope`,
   * `leyyo.cache.eager-request`.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    settings: CacheSettings<O, C>,
    library?: unknown,
    topology: CacheTopology = 'standalone',
  ) {
    const given = name ?? CACHE_DEFAULT_NAME;
    if (!NAME.test(given)) {
      throw new DeveloperError(
        'leyyo.cache.invalid-name',
        'A cache connection name is kebab-case',
        {
          name: given,
          hint: 'A cache connection name is a lookup key (cache.get(name)), a config prefix part and a metric label; kebab-case keeps it one form everywhere.',
          fix: `Give the setup a kebab-case name: ${this.constructor.name}.named('sessions').configure(...), or ${this.constructor.name}.configure(...) for main.`,
        },
      );
    }
    this.tech = tech;
    this.name = given;
    this.topology = topology;
    this._settings = settings;
    this._libraryGiven = library;
    if ('options' in settings) {
      this._prefix = this._prefixOf(settings.options);
      this._checkCommandTimeout(settings.options);
      this._checkScope(settings.options);
    }
  }

  /**
   * The view of the connection for the packages of leyyo.
   * @internal
   */
  get $leyyo(): CacheBaseLeyyo<O> {
    this._leyyo ??= {
      options: () => this.resolved(),
      library: this._libraryGiven,
      isEager: () =>
        !this._isPerRequest(this._areaSettings()?.eager) &&
        (this._areaSettings()?.eager ??
          (this.resolved().eager ??
            (this.constructor as { defaultEager?: boolean }).defaultEager) === true),
      setHooks: (own) => {
        this._ownHooks = own;
      },
    };
    return this._leyyo;
  }

  /**
   * Prefix of every key, without the trailing `:`.
   * @throws {ConfigLoadError} and {DeveloperError} of the config, read here when it is not yet.
   */
  get prefix(): string {
    this._prefix ??= this._prefixOf(this.resolved());
    return this._prefix;
  }

  /**
   * The options, resolved once: those given in code, or the values of the config, read after the
   * config is loaded. Drivers read them when they connect.
   * @throws {ConfigLoadError}, {DeveloperError} `leyyo.core.config.wrong-config`,
   * `leyyo.cache.invalid-prefix`, `leyyo.cache.invalid-command-timeout`,
   * `leyyo.cache.unsupported-scope`,
   * `leyyo.cache.eager-request`.
   */
  protected resolved(): O {
    if (this._resolved === undefined) {
      const read = sourceSettings.read(this._settings, { area: 'cache', name: this.name });
      const resolved = 'options' in read ? read.options : this.toOptions(read.config);
      this._checkCommandTimeout(resolved);
      if (!('options' in read)) {
        // Options in code were checked at attach; a driver may turn the config's values.
        this._checkScope(resolved);
      }
      this._resolved = resolved;
      this._prefix ??= this._prefixOf(resolved);
    }
    return this._resolved;
  }

  /**
   * The options of a config: the config itself by default, since the config class implements the
   * options interface (`C` = `O`). A driver whose config differs (`dsr.3.5`) turns it here.
   */
  protected toOptions(values: C): O {
    return values as unknown as O;
  }

  /**
   * Warns that the options of `.native(...)` named in `owned` are ignored: Leyyo sets them itself.
   * @param native the options given to `.native(...)`.
   */
  protected warnOwned(native: object, owned: readonly string[]): void {
    const given = native as Readonly<Record<string, unknown>>;
    const ignored = owned.filter((k) => given[k] !== undefined);
    if (ignored.length > 0) {
      log.warn('options of .native(...) owned by leyyo are ignored', {
        cache: this.name,
        driver: this.tech,
        ignored,
      });
    }
  }

  /**
   * `commandTimeoutMs` is a whole number from 0 to the longest timer: a negative one would turn
   * the limit off unseen, and one above 2^31-1 ms (or a fraction, `NaN`, `Infinity`) would make
   * Node.js fire the timer at once, failing every command.
   * @throws {DeveloperError} `leyyo.cache.invalid-command-timeout`.
   */
  private _checkCommandTimeout(options: O): void {
    const given = options.commandTimeoutMs;
    if (
      given === undefined ||
      (Number.isSafeInteger(given) && given >= 0 && given <= MAX_TIMER_MS)
    ) {
      return;
    }
    throw new DeveloperError(
      'leyyo.cache.invalid-command-timeout',
      'A cache command timeout is a whole number of milliseconds from 0 to 2147483647',
      {
        connection: this.name,
        driver: this.tech,
        commandTimeoutMs: given,
        hint: 'A negative value would turn the limit off unseen, and a value above 2147483647 ms (or a fraction, NaN, Infinity) makes Node.js fire the timer at once, so every command would fail.',
        fix: `Give commandTimeoutMs in whole milliseconds, e.g. 2000, or 0 for no limit: .configure({ ..., commandTimeoutMs: 2000 }), or the config key CACHE_${this.tech.toUpperCase()}_COMMAND_TIMEOUT_MS.`,
      },
    );
  }

  /**
   * Refuses a `connectionScope` the driver does not run, and `eager: true` with the request scope.
   * @throws {DeveloperError} `leyyo.cache.unsupported-scope`, `leyyo.cache.eager-request`.
   */
  private _checkScope(options: O): void {
    const scope = this._scopeOf(options);
    if (this.connectionScopes.includes(scope)) {
      if (scope === 'request' && (options as { readonly eager?: boolean }).eager === true) {
        this._refuseEagerRequest('eager: true');
      }
      return;
    }
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.cache.unsupported-scope',
      `${driver} (${this.name}) does not run with the connection scope ${scope}`,
      {
        connection: this.name,
        driver: this.tech,
        scope,
        scopes: [...this.connectionScopes],
        hint: 'A client per request is for runtimes that forbid reusing a socket across requests (Cloudflare Workers); the drivers of Node.js open one client for the process.',
        fix: `Leave connectionScope out of the options of ${driver} (process), or use a driver that runs per request.`,
      },
    );
  }

  /** The `connectionScope` of the options; `process` without it. */
  private _scopeOf(options: O): CacheConnectionScope {
    return options.connectionScope ?? 'process';
  }

  /**
   * Whether the connection has the request scope, so nothing opens it at start: its client opens
   * per request.
   * @throws {DeveloperError} `leyyo.cache.eager-request` when `CACHE_EAGER` (`area`) turns it on.
   */
  private _isPerRequest(area: boolean | undefined): boolean {
    if (this._scopeOf(this.resolved()) !== 'request') {
      return false;
    }
    if (area === true) {
      this._refuseEagerRequest('CACHE_EAGER=true');
    }
    return true;
  }

  /**
   * Refuses to open a connection with the request scope at start.
   * @throws {DeveloperError} `leyyo.cache.eager-request`.
   */
  private _refuseEagerRequest(given: string): never {
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.cache.eager-request',
      `${driver} (${this.name}) opens a client per request and cannot open at start (${given})`,
      {
        connection: this.name,
        driver: this.tech,
        given,
        hint: 'With connectionScope request the client opens for each request and closes after it; at start there is no request, so the connection cannot be eager.',
        fix: `Leave eager out of the options of the "${this.name}" connection (or set it false) and unset CACHE_EAGER and CACHE_<DRIVER>_EAGER, or use connectionScope process.`,
      },
    );
  }

  private _prefixOf(options: O): string {
    const prefix = options.prefix ?? systemInfo.serviceName;
    if (prefix === undefined || prefix === '' || prefix.endsWith(':')) {
      throw new DeveloperError(
        'leyyo.cache.invalid-prefix',
        'A cache prefix is not empty and has no trailing colon; without a service name, give one',
        {
          prefix,
          hint: 'Every key is written as <prefix>:<key>, so connections of different services never share keys; an empty prefix or one ending with a colon breaks that form.',
          fix: `Give a prefix without a trailing colon: .configure({ ..., prefix: 'orders' }), or the config key CACHE_${this.tech.toUpperCase()}_PREFIX.\nOr leave the prefix out where the service name is known (systemInfo.serviceName); it is used then.`,
        },
      );
    }
    return prefix;
  }

  /** What the driver does with its server: the `static direction` of its class. */
  get direction(): ConnectionDirection {
    return (this.constructor as { direction?: ConnectionDirection }).direction ?? 'outbound';
  }

  /** `CACHE_EAGER`, once the config is loaded. */
  private _areaSettings(): CacheConfig | undefined {
    return config.isLoaded ? config.get(CacheConfig) : undefined;
  }

  /**
   * The client of the driver's library, for what Leyyo does not offer. With `connectionScope`
   * `process` it is one object for the process; with `request` it may be the client of the
   * current request only: read it where it is used, never keep it in a field or across requests
   * (Workers refuse a socket of another request).
   * @throws {DeveloperError} `leyyo.cache.not-open` before the connection is open.
   */
  abstract get native(): N;

  /**
   * How long the client of the connection lives: `process` (default), one client opened once and
   * shared by every command until shutdown, so `native` is the same object for every command;
   * `request`, one client per request (an edge driver), so `native` belongs to the request that
   * reads it and is never kept beyond it. Read from the options, so after the config is loaded
   * for a config source.
   */
  get connectionScope(): CacheConnectionScope {
    return this._scopeOf(this.resolved());
  }

  /**
   * The connection scopes the driver runs: `process` only; a driver that opens a client per
   * request adds `request`. Asked while the connection is built, so a getter, never a field.
   */
  protected get connectionScopes(): readonly CacheConnectionScope[] {
    return PROCESS_SCOPE;
  }

  /** Whether the connection is open and commands can be sent. */
  abstract get isConnected(): boolean;

  /**
   * Opens the connection: `CacheHost` calls it at bootstrap for an eager connection, else its first
   * command does, after the config is loaded. Once it is open, the hooks are told (`opened`), without waiting for them: the connection's own
   * (`.hook(...)` of its setup) when it has any, else those of `cache.hook(...)` and of every data
   * source. A second call while one is in flight shares it. The signal of the first call and
   * connection shutdown can abort that attempt.
   * @throws {ConfigLoadError} when the config of the connection is missing or wrong.
   * @throws {CacheUnavailableError} when the server cannot be reached; a failure of the driver's
   * library is mapped as for a command (`CacheTimeoutError`, the class of `errorClassOf`), never
   * thrown as it is.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (
      this._closing !== undefined ||
      this._shutting !== undefined ||
      this._connectAbort?.signal.aborted === true
    ) {
      throw new CacheUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' });
    }
    if (this._connecting !== undefined) {
      return this._connecting;
    }
    const controller = new AbortController();
    this._connectAbort = controller;
    const openingSignal =
      signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const connecting = this._open(openingSignal, this._generation);
    this._connecting = connecting;
    try {
      await connecting;
    } finally {
      if (this._connecting === connecting) {
        this._connecting = undefined;
        this._connectAbort = undefined;
      }
    }
  }

  /** Opens the library's connection, then tells the hooks once; `connect` keeps it in flight. */
  private async _open(signal: AbortSignal, generation: number): Promise<void> {
    try {
      await this.open(signal);
    } catch (e) {
      // An aborted open ends with the reason of its abort, as the caller gave it.
      if (signal.aborted && e === signal.reason) {
        throw e;
      }
      throw this._errorOf(e, 'connect');
    }
    if (signal.aborted) {
      if (this._isOwnLateOpen(generation)) {
        await closing.quietly(() => this._shutWithin(this._closeLimit(), true), {
          area: 'cache',
          connection: this.name,
        });
      } else {
        // A newer connection opened since the close gave up on this attempt; closing the library
        // now would close that one.
        log.warn('an abandoned cache open settled after a newer connection started', {
          cache: this.name,
        });
      }
      signal.throwIfAborted();
    }
    if (this._openedAt !== undefined) {
      return;
    }
    this._openedAt = Date.now();
    sourceHookTool.opened(cacheHooks, {
      area: 'cache',
      tech: this.tech,
      name: this.name,
      driver: this,
      settings: this._settings,
      options: this.resolved(),
      library: this._libraryGiven,
      own: this._ownHooks,
    });
  }

  /**
   * Closes the connection, bounding the wait for any active open and for driver cleanup: each
   * phase takes at most half of `timeoutMs`, capped by the close bound of the connection (the
   * command timeout, or its default). An open or a shutdown of the library that outlasts its
   * phase is given up: a later `connect` opens a new connection, and the old one's late end never
   * touches it. A `connect` while the close runs is refused with `CacheUnavailableError`.
   */
  close(timeoutMs?: number): Promise<void> {
    this._closing ??= Promise.resolve()
      .then(() => this._closeWithin(timeoutMs))
      .finally(() => {
        this._closing = undefined;
      });
    return this._closing;
  }

  private _closeLimit(): number {
    return this._resolved === undefined ? CACHE_DEFAULT_COMMAND_TIMEOUT_MS : this.closeTimeoutMs;
  }

  private async _closeWithin(timeoutMs?: number): Promise<void> {
    const limit = this._closeLimit();
    const phaseMs =
      timeoutMs === undefined ? limit : Math.min(limit, Math.max(1, Math.floor(timeoutMs / 2)));
    const opening = this._connecting;
    if (opening !== undefined) {
      const reason = new CacheUnavailableError({
        connection: this.name,
        driver: this.tech,
        op: 'close',
      });
      if (this.canAbortOpen) {
        this._connectAbort?.abort(reason);
      }
      if (await timeLimits.outlasts(opening, phaseMs)) {
        this._connectAbort?.abort(reason);
        this._abandonOpen(opening);
        log.warn('a cache connection was still opening at close timeout', {
          cache: this.name,
          timeoutMs: phaseMs,
        });
      }
    }
    const openedAt = this._openedAt;
    this._openedAt = undefined;
    try {
      await this._shutWithin(phaseMs);
    } finally {
      if (openedAt !== undefined) {
        sourceHookTool.closed(cacheHooks, {
          area: 'cache',
          tech: this.tech,
          name: this.name,
          openedAt,
          own: this._ownHooks,
        });
      }
    }
  }

  private _beginShut(cleanLateOpen: boolean): Promise<void> {
    const pending = this._shutting;
    if (pending !== undefined && !cleanLateOpen) {
      return pending;
    }
    const work =
      pending === undefined
        ? this._shut()
        : pending.catch(() => undefined).then(() => this._shut());
    const shutting = work.finally(() => {
      if (this._shutting === shutting) {
        this._shutting = undefined;
      }
    });
    this._shutting = shutting;
    return shutting;
  }

  /** The driver's `shut`, its failure mapped as for a command. */
  private async _shut(): Promise<void> {
    try {
      await this.shut();
    } catch (e) {
      throw this._errorOf(e, 'close');
    }
  }

  private async _shutWithin(timeoutMs: number, cleanLateOpen = false): Promise<void> {
    const shutting = this._beginShut(cleanLateOpen);
    if (await timeLimits.outlasts(shutting, timeoutMs)) {
      // The library's connection is given up: a later `connect` opens a new one.
      if (this._shutting === shutting) {
        this._shutting = undefined;
        this._generation++;
      }
      log.warn('a cache connection did not close in time', { cache: this.name, timeoutMs });
      return;
    }
    await shutting;
  }

  /**
   * Gives up an open that outlasted its close: a later `connect` starts a new one instead of
   * waiting for, or being refused by, this attempt.
   */
  private _abandonOpen(opening: Promise<void>): void {
    if (this._connecting !== opening) {
      return;
    }
    this._connecting = undefined;
    this._connectAbort = undefined;
    this._generation++;
  }

  /**
   * Whether the late client of the attempt of `generation` may be closed through `shut`: it is
   * the current attempt, or no newer connection opened or started since it was given up.
   */
  private _isOwnLateOpen(generation: number): boolean {
    return (
      generation === this._generation ||
      (this._connecting === undefined && this._openedAt === undefined)
    );
  }

  /**
   * Opens the connection of the driver's library; does nothing when it is open. A driver loads its
   * library here (`await import(...)`, types with `import type`), so an application whose
   * connection never opens never loads it.
   */
  protected abstract open(signal?: AbortSignal): Promise<void>;

  /** Whether close can cancel the driver's in-flight open rather than waiting for its result. */
  protected readonly canAbortOpen: boolean = false;

  /**
   * Closes the connection of the driver's library; does nothing when it is closed. It takes the
   * client off the driver before its first `await`: a close that gives up on a slow shutdown lets
   * a new open start, and the late end of the old shutdown must not touch the new client.
   */
  protected abstract shut(): Promise<void>;

  /**
   * Answers when the server does; for health checks.
   * @throws {CacheUnavailableError} When it does not.
   */
  async ping(): Promise<void> {
    await this._call('ping', () => this.sendPing());
  }

  /**
   * Runs a command of the driver's library that the cache has no method for (a script, a
   * `PUBLISH`), as the cache runs its own: opened on first use, within `commandTimeoutMs`, its
   * failures mapped, the state of the connection told, a client that no longer answers replaced
   * where the driver does that. Keys get no prefix.
   * @param op the name of the call, for the error and the log.
   * @param work sends the command on the client it is given; never keep that client.
   * @param onLate gets an answer that came after the call failed for its time, e.g. to undo it.
   * @throws {CacheTimeoutError} When the server did not answer in time; the command may still run.
   * @throws {CacheUnavailableError} When the connection is down, and the other error classes.
   */
  async runRaw<T>(
    op: string,
    work: (native: N) => Promise<T>,
    onLate?: (value: T) => void,
  ): Promise<T> {
    let isGivenUp = false;
    try {
      return await this._call(op, async () => {
        const value = await work(this.native);
        // Read after the answer: the call may have been given up meanwhile.
        if (isGivenUp) {
          onLate?.(value);
        }
        return value;
      });
    } catch (e) {
      isGivenUp = true;
      throw e;
    }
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
    entries.forEach(([, v]) => {
      this._checkValue(v);
    });
    const full = entries.map(([k, v]): [string, string] => [this._key(k), v]);
    await this._run('setMany', () => this.writeMany(full, ttlSeconds), 'set');
  }

  /**
   * Writes the value with its TTL only when the key is missing, in one command (Redis `SET NX EX`,
   * memcached `add`), so of two callers at once only one writes; returns whether it was written. A
   * key that holds a value or a remembered revision (`setIfNewer`, `retire`) is not missing. A claim
   * that only one of several pods may take (the event ledger of `@leyyo/broker`).
   */
  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    this._checkTtl(ttlSeconds);
    this._checkValue(value);
    const full = this._key(key);
    return this._run('setIfAbsent', () => this.writeIfAbsent(full, value, ttlSeconds), 'set');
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
    this._checkValue(value);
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

  /**
   * Removes the key only when it holds this value (as `get` reads it), with its remembered
   * revision, in one step: a script on Redis, a `cas` on memcached (written to expire at once).
   * Returns whether it removed it. Frees a claim of `setIfAbsent` only while it is still the
   * caller's own: a claim that expired and was taken by another caller meanwhile stays (the event
   * ledger of `@leyyo/broker`).
   * @throws {DeveloperError} `leyyo.cache.reserved-value` for a value that starts with `\x01`.
   */
  async deleteIfEqual(key: string, value: string): Promise<boolean> {
    this._checkValue(value);
    const full = this._key(key);
    return this._run('deleteIfEqual', () => this.removeIfEqual(full, value), 'delete');
  }

  /**
   * Whether the keys under a prefix can be found (`deleteByPrefix`): Redis alone or as a cluster;
   * not behind a proxy (Twemproxy has no `SCAN`), not Memcached.
   */
  get canScan(): boolean {
    return this.hasScan && this.topology !== 'proxy';
  }

  /** Whether the driver goes over keys with `SCAN` (`removeMatching`); off by default. */
  protected readonly hasScan: boolean = false;

  /**
   * Removes every key that starts with the prefix (after the connection's own), going over the
   * keys with `SCAN`; returns how many it removed. Slow on a large cache: for a clear asked by
   * hand, never on the path of a request.
   * @throws {DeveloperError} `leyyo.cache.scan-unsupported` when `canScan` is false,
   * `leyyo.cache.invalid-key` for an empty prefix.
   */
  async deleteByPrefix(prefix: string): Promise<number> {
    const full = this._key(prefix);
    if (!this.canScan) {
      throw new DeveloperError(
        'leyyo.cache.scan-unsupported',
        'The keys of this cache connection cannot be listed',
        {
          connection: this.name,
          driver: this.tech,
          topology: this.topology,
          hint: 'deleteByPrefix goes over the keys with SCAN, which only Redis alone or a Redis Cluster offer; a proxy (Twemproxy) and Memcached do not.',
          fix: 'Check cache.canScan before the call and delete known keys with delete(keys) otherwise; the rest leave with their TTL.',
        },
      );
    }
    // A glob of SCAN MATCH: the marks of a pattern in the prefix are escaped.
    const pattern = `${full.replace(/[*?[\]\\]/g, (c) => `\\${c}`)}*`;
    return this._run('deleteByPrefix', () => this.removeMatching(pattern), 'delete');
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

  /**
   * Adds keys of this cache to a reference set (`<name>:$:<id>`), as full keys with the prefix,
   * so `purge` removes them in one command on Redis; sets its TTL.
   */
  async addRefs(refKey: string, keys: readonly string[], ttlSeconds: number): Promise<void> {
    this._checkTtl(ttlSeconds);
    if (keys.length === 0) {
      return;
    }
    const full = this._key(refKey);
    const members = keys.map((k) => this._key(k));
    await this._run('addRefs', () => this.addMembers(full, members, ttlSeconds), 'set');
  }

  /**
   * The full key of a key, with the prefix of the connection: what a link holds, so `follow` and
   * scripts reach its target without building it again.
   * @throws {DeveloperError} `leyyo.cache.invalid-key` for an empty key.
   */
  fullKey(key: string): string {
    return this._key(key);
  }

  /**
   * Follows a link: reads the link, which holds a full key (`fullKey`), and the value of that key;
   * a link whose target is gone is removed on the way, from the reference of the target too. In one atomic command on Redis (a script),
   * in steps elsewhere. `undefined` without the link or its target.
   */
  async follow(linkKey: string): Promise<string | undefined> {
    const full = this._key(linkKey);
    return this._run(
      'follow',
      () => this.readLinked(full),
      'get',
      (v) => (v === undefined ? { miss: 1 } : { hit: 1 }),
    );
  }

  /**
   * Writes links to a target key, each holding its full key (`fullKey`), and adds them to the
   * reference of the target; writes the value of the target too when it is given. All with one TTL,
   * in one atomic command on Redis (a script), in steps elsewhere. Keys follow the marks of leyyo:
   * a target `<head>:@:<id>` has its reference at `<head>:$:<id>`, its links are `<head>:#<field>:
   * <value>`.
   *
   * With a `revision` the value is written like `setIfNewer`: when the target holds a higher
   * revision (a newer value, or a key `retire` left), nothing is written, neither the value nor the
   * links, and the answer is `false`. `true` otherwise.
   */
  async setLinked(
    link: {
      readonly target: string;
      readonly links: readonly string[];
      readonly ref: string;
      readonly value?: string;
      readonly revision?: number;
    },
    ttlSeconds: number,
  ): Promise<boolean> {
    this._checkTtl(ttlSeconds);
    if (link.links.length === 0 && link.value === undefined) {
      return true;
    }
    if (link.value !== undefined) {
      this._checkValue(link.value);
    }
    const revision = link.value === undefined ? undefined : link.revision;
    if (revision !== undefined) {
      this._checkRevision(revision);
    }
    const target = this._key(link.target);
    const links = link.links.map((k) => this._key(k));
    const ref = this._key(link.ref);
    return this._run(
      'setLinked',
      () => this.writeLinked(target, links, ref, link.value, ttlSeconds, revision),
      'set',
    );
  }

  /**
   * Removes the reference sets with every key they hold, and the keys; in one atomic command on
   * Redis (a script), in two steps elsewhere. Revisions remembered by `retire` stay.
   */
  async purge(refKeys: readonly string[], keys: readonly string[]): Promise<void> {
    if (refKeys.length === 0 && keys.length === 0) {
      return;
    }
    const refs = refKeys.map((k) => this._key(k));
    const full = keys.map((k) => this._key(k));
    await this._run('purge', () => this.removeRefs(refs, full), 'delete');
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
  /** Writes a full key with a TTL when it is missing (no value, no revision); atomically. */
  protected abstract writeIfAbsent(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean>;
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
  /**
   * Removes a full key and its remembered revision when its value (without the revision) equals
   * the given one; atomically. Whether it removed it.
   */
  protected abstract removeIfEqual(key: string, value: string): Promise<boolean>;
  /**
   * Removes the keys matching a `SCAN` pattern; returns how many. Only drivers whose `canScan` is
   * true override it.
   */
  protected removeMatching(pattern: string): Promise<number> {
    throw new DeveloperError('leyyo.cache.scan-unsupported', 'The driver has no SCAN', {
      connection: this.name,
      driver: this.tech,
      pattern,
      hint: 'canScan is true but the driver does not override removeMatching.',
      fix: 'Override removeMatching(pattern) in the driver, or leave canScan false.',
    });
  }

  /** Adds members to the set of a full key and sets its TTL. */
  protected abstract addMembers(
    key: string,
    members: readonly string[],
    ttlSeconds: number,
  ): Promise<void>;
  /** Reads the set of a full key. */
  protected abstract readMembers(key: string): Promise<string[]>;

  /**
   * Removes members from the set of a full key. Here: the set is read and written again without
   * them; drivers with sets of their own override it.
   */
  protected async removeMembers(key: string, members: readonly string[]): Promise<void> {
    const left = (await this.readMembers(key)).filter((m) => !members.includes(m));
    await this.remove([key]);
    if (left.length > 0) {
      await this.addMembers(key, left, REF_TTL_SECONDS);
    }
  }

  /**
   * Reads a full link key and the full key it holds, and removes the link when its target is
   * gone; a driver with scripts does it in one command. Here: in steps.
   */
  protected async readLinked(link: string): Promise<string | undefined> {
    const target = await this.readOne(link);
    if (target === undefined) {
      return undefined;
    }
    const value = await this.readOne(target);
    if (value === undefined) {
      await this.remove([link]);
      const ref = refOf(target);
      if (ref !== undefined) {
        await this.removeMembers(ref, [link]);
      }
    }
    return value;
  }

  /**
   * Writes full link keys holding a full target key, adds them to the full reference key, and
   * writes the target's value when given; with a `revision` only when the target holds no higher
   * one (`writeIfNewer`), and nothing at all otherwise. A driver with scripts does it in one
   * command. `false` when a higher revision kept the target.
   */
  protected async writeLinked(
    target: string,
    links: readonly string[],
    ref: string,
    value: string | undefined,
    ttlSeconds: number,
    revision?: number,
  ): Promise<boolean> {
    if (value !== undefined && revision !== undefined) {
      if (!(await this.writeIfNewer(target, value, revision, ttlSeconds))) {
        return false;
      }
      await this._writeLinks(target, links, ref, undefined, ttlSeconds);
      return true;
    }
    await this._writeLinks(target, links, ref, value, ttlSeconds);
    return true;
  }

  /** Writes the links of a target, and its value when given, without a revision. */
  private async _writeLinks(
    target: string,
    links: readonly string[],
    ref: string,
    value: string | undefined,
    ttlSeconds: number,
  ): Promise<void> {
    const entries = [
      ...(value === undefined ? [] : [[target, value] as const]),
      ...links.map((l) => [l, target] as const),
    ];
    if (entries.length > 0) {
      await this.writeMany(entries, ttlSeconds);
    }
    if (links.length > 0) {
      await this.addMembers(ref, links, ttlSeconds);
    }
  }

  /**
   * Removes full reference keys with the full keys they hold, and full keys; a driver with
   * scripts does it in one command. Here: the sets are read, then everything is removed.
   */
  protected async removeRefs(refs: readonly string[], keys: readonly string[]): Promise<void> {
    const members = (await Promise.all(refs.map((r) => this.readMembers(r)))).flat();
    const all = [...new Set([...refs, ...members, ...keys])];
    if (all.length > 0) {
      await this.remove(all);
    }
  }

  /** A value never starts with `\x01`: the Redis drivers mark a value with its revision so. */
  private _checkValue(value: string): void {
    if (value.startsWith('\x01')) {
      throw new DeveloperError(
        'leyyo.cache.reserved-value',
        'A cache value does not start with \\x01',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A value that starts with \\x01 carries its revision (setIfNewer, retire); a plain value of that form would be read as one.',
          fix: 'Encode the value (JSON never starts with \\x01), or prefix it with another character.',
        },
      );
    }
  }

  private _key(key: string): string {
    if (key === '') {
      throw new DeveloperError('leyyo.cache.invalid-key', 'A cache key is not empty', {
        connection: this.name,
        driver: this.tech,
        hint: 'Keys are written as <prefix>:<key>; an empty key would address the prefix itself.',
        fix: 'Give a key that names the entry, e.g. `order:${id}`.',
      });
    }
    return `${this.prefix}:${key}`;
  }

  private _checkTtl(ttlSeconds: number): void {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new DeveloperError(
        'leyyo.cache.invalid-ttl',
        'A cache TTL is a positive integer of seconds',
        {
          ttlSeconds,
          hint: 'Every cache entry expires; its TTL is a whole number of seconds greater than 0.',
          fix: 'Give the TTL in whole seconds, e.g. 600 for 10 minutes; round a computed value with Math.ceil(ms / 1000).',
        },
      );
    }
  }

  private _checkRevision(revision: number): void {
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new DeveloperError(
        'leyyo.cache.invalid-revision',
        'A cache revision is a non-negative integer',
        {
          revision,
          hint: 'Revisions order the writes of one key (setIfNewer, retire); they are whole numbers from 0 up.',
          fix: "Pass the record's revision from the store (a version counter, or a timestamp in ms), a non-negative safe integer.",
        },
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

  /**
   * Sends a call to the library: an error of the package comes out as it is, the driver's own
   * command timeout becomes `CacheTimeoutError`, an error the driver knows (`errorClassOf`) its
   * class, and every other failure `CacheUnavailableError`. A connection left for its first
   * command opens first (`ensureOpen` of its `connections` entry). An optional connection known to be down
   * fails at once (not the ping, which tells whether it is back), and each result tells
   * `connections` of `@leyyo/core` whether it is up: only `CacheUnavailableError` marks it down.
   */
  private async _call<T>(op: string, call: () => Promise<T>): Promise<T> {
    const connection = connections.find('cache', this.name);
    if (op !== 'ping') {
      connection?.assertUp();
    }
    if (connection !== undefined && !this.isConnected) {
      // A connection left for its first command opens here; concurrent first calls share one
      // open. Its failure is told to the connection by `ensureOpen` itself.
      try {
        await connection.ensureOpen();
      } catch (e) {
        throw this._errorOf(e, op);
      }
    }
    if (!this.isConnected) {
      const error = new CacheUnavailableError({ connection: this.name, driver: this.tech, op });
      connection?.report(error);
      throw error;
    }
    try {
      // A sweep sends many commands; its driver bounds each of them instead of the whole.
      const result = await (op === 'deleteByPrefix' ? call() : this.timed(op, call));
      connection?.report();
      return result;
    } catch (e) {
      const error = this._errorOf(e, op);
      connection?.report(error);
      throw error;
    }
  }

  /** The error of the package for a failure of the driver's library. */
  private _errorOf(e: unknown, op: string): BaseError {
    if (e instanceof BaseError) {
      return e;
    }
    const cause = this.causeOf(e);
    if (this.isCommandTimeout(e)) {
      return CacheTimeoutError.from(cause, {
        connection: this.name,
        driver: this.tech,
        op,
        timeoutMs: this.commandTimeoutMs,
      });
    }
    const cls = this.errorClassOf?.(e) ?? CacheUnavailableError;
    return cls.from(cause, { connection: this.name, driver: this.tech, op });
  }

  /**
   * The error class of an error of the driver's library; `undefined` for a failure that is not an
   * answer of the server (a closed or broken connection, a socket error), which becomes
   * `CacheUnavailableError` and marks the connection down. A driver maps the error replies of its
   * server here: a limit to `CacheQuotaError`, any other reply to `CacheServerError` (`dsr.10.1`,
   * `dsr.10.2`). A driver without it leaves every such failure to `CacheUnavailableError`.
   */
  protected errorClassOf?(e: unknown): CacheErrorClass | undefined;

  /**
   * What is kept as the cause of a failure of the driver's library, which the logs show: the error
   * itself. A driver whose library writes keys or values into its errors gives one without them.
   */
  protected causeOf(e: unknown): unknown {
    return e;
  }

  /**
   * Whether an error of the driver's library is its own command timeout, which becomes
   * `CacheTimeoutError` instead of `CacheUnavailableError`; only `CacheTimeoutError` itself by
   * default.
   */
  protected isCommandTimeout(e: unknown): boolean {
    return e instanceof CacheTimeoutError;
  }

  /**
   * The command timeout of the connection (`commandTimeoutMs` of its options), in milliseconds;
   * `0` is no limit.
   */
  protected get commandTimeoutMs(): number {
    return this.resolved().commandTimeoutMs ?? CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  }

  /**
   * The longest wait of a close for the answers its client still waits for: the command timeout,
   * or `CACHE_DEFAULT_COMMAND_TIMEOUT_MS` when it is off (`0`), so a close never hangs on a lost
   * server; the driver drops the connection after it.
   */
  protected get closeTimeoutMs(): number {
    const command = this.commandTimeoutMs;
    return command > 0 ? command : CACHE_DEFAULT_COMMAND_TIMEOUT_MS;
  }

  /**
   * Runs `work` within the command timeout: without an answer by then it fails with
   * `CacheTimeoutError` and `commandTimedOut` is told; a late answer or failure of `work` is
   * dropped. Drivers use it for the commands they send outside the public methods (a probe, a
   * connect), with a longer `timeoutMs` where the work is longer than one command.
   */
  protected async timed<T>(
    op: string,
    work: () => Promise<T>,
    timeoutMs: number = this.commandTimeoutMs,
  ): Promise<T> {
    const pending = work();
    if (timeoutMs <= 0) {
      return pending;
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // The command may still end; its result has no one to go to.
        pending.catch(() => undefined);
        this.commandTimedOut(op);
        reject(new CacheTimeoutError({ connection: this.name, driver: this.tech, op, timeoutMs }));
      }, timeoutMs);
    });
    try {
      return await Promise.race([pending, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Told when a command ran out of its time, before the caller gets `CacheTimeoutError`; a driver
   * whose library never gives up on a lost socket replaces the connection here. Only logs at
   * `debug` by default.
   */
  protected commandTimedOut(op: string): void {
    log.debug('a cache command ran out of its time', { cache: this.name, driver: this.tech, op });
  }
}
