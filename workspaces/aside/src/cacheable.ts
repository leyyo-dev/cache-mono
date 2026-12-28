import { createHash } from 'node:crypto';
import {
  asl,
  defineMethodInterceptor,
  DeveloperError,
  testResets,
  type MethodCall,
  type Token,
} from '@leyyo/core';
import { CacheAside } from './cache-aside.ts';
import { FQN } from './leyyo/namespace.ts';

/** How the key of a call is made from its arguments. */
export type CacheKeyOf = (...args: readonly never[]) => string | number;

/** Options of `@Cacheable`. */
export interface CacheableOptions {
  /**
   * The cache-aside the values go into, kebab-case (`fx-rate`); `@CacheEvict` with the same name
   * drops them. Methods that share a name share their values.
   */
  readonly name: string;
  /**
   * The key of a call from its arguments. Without it, a method of one string or number argument is
   * keyed by it and a method without arguments by `-`; any other method needs it.
   */
  readonly key?: CacheKeyOf;
  /**
   * Fields of the call's context (`asl`) the answer depends on, beside the arguments: the caller's
   * language, the tenant, the user (`[callLanguage.tokens.language, tenant.tokens.id]`). Their
   * values, read at the call, are part of the key, so callers of another tenant or language never
   * get each other's values; a field with no value counts as `-`, and a field marked `pii` goes
   * in as a hash, never as it is. Left out, the fields of `cacheableDefaults.context(...)` are
   * taken (none without it); `[]` shares the values across every context on purpose.
   */
  readonly context?: readonly Token<unknown>[];
  /** How long a found value stays; 600 (10 minutes) by default. */
  readonly ttlSeconds?: number;
  /** How long "not found" (`undefined`) stays; 300 (5 minutes) by default. */
  readonly missingTtlSeconds?: number;
  /** The cache connection; `main` when left out. */
  readonly cache?: string;
}

/** Options of `@CacheEvict`. */
export interface CacheEvictOptions {
  /** The name of the `@Cacheable` whose values it drops. */
  readonly name: string;
  /**
   * The keys of a call from its arguments, the way `@Cacheable` made them; one key or several.
   * Without it, the first argument is the key when it is a string or a number (`setRate(pair,
   * rate)`), and a method without arguments drops `-`. The context fields of the `@Cacheable` are
   * added as they are in this call.
   */
  readonly key?: (...args: readonly never[]) => string | number | readonly (string | number)[];
}

/**
 * The context fields every `@Cacheable` without its own `context` keys its values by, set once
 * at the start of an application (nvl-1074): a multi-tenant application names its tenant here, so
 * a method that forgets `context` never serves one tenant's answer to another.
 */
export interface CacheableDefaults {
  /**
   * Sets the context fields of every `@Cacheable` without `context`
   * (`cacheableDefaults.context([shopCtx.tokens.tenantId])`); a method keeps its own `context`,
   * and `context: []` shares its values across every context.
   * @throws {DeveloperError} `leyyo.cache.aside.defaults-late` once a `@Cacheable` was called:
   * its keys were made without them.
   */
  context(tokens: readonly Token<unknown>[]): void;
  /** The context fields set, `[]` without. */
  readonly tokens: readonly Token<unknown>[];
  /** Only for tests: forgets the fields set. */
  $testReset(): void;
}

/** A cache-aside of `@Cacheable`, the context fields of its keys and its settings. */
interface Made {
  readonly aside: CacheAside<unknown>;
  readonly context: readonly Token<unknown>[];
  readonly settings: string;
}

/** The cache-asides made for `@Cacheable` and `@CacheEvict`, by name. */
class CacheableAsides {
  private readonly _made = new Map<string, Made>();
  /**
   * The options of the first `@Cacheable` of each name, taken when its class is defined, so an
   * eviction can build the key of a name this process never read. Kept across the test resets:
   * classes are defined once, when their module loads.
   */
  private readonly _declared = new Map<string, CacheableOptions>();

  /** Takes the options of a `@Cacheable`, when its class is defined. */
  declare(options: CacheableOptions): void {
    if (!this._declared.has(options.name)) {
      this._declared.set(options.name, options);
    }
  }

  /**
   * The cache-aside of a name, made at its first use; a second `@Cacheable` of the name with
   * other settings is a developer error.
   */
  of(options: CacheableOptions, where: string): Made {
    const context = options.context ?? cacheableDefaults.tokens;
    const settings = JSON.stringify([
      options.ttlSeconds,
      options.missingTtlSeconds,
      options.cache,
      context.map((t) => t.fqn),
    ]);
    const made = this._made.get(options.name);
    if (made !== undefined) {
      if (made.settings !== settings) {
        throw new DeveloperError(
          'leyyo.cache.aside.cacheable-conflict',
          `@Cacheable '${options.name}' is used with other settings`,
          {
            name: options.name,
            target: where,
            hint: 'Methods that share a name share their values, so their TTLs, connection and context fields are one.',
            fix: `Give ${where} the ttlSeconds, missingTtlSeconds, cache and context of the other @Cacheable('${options.name}'), or another name.`,
          },
        );
      }
      return made;
    }
    const aside = new CacheAside<unknown>({
      name: options.name,
      load: () => Promise.resolve(undefined),
      ...(options.ttlSeconds === undefined ? {} : { ttlSeconds: options.ttlSeconds }),
      ...(options.missingTtlSeconds === undefined
        ? {}
        : { missingTtlSeconds: options.missingTtlSeconds }),
      ...(options.cache === undefined ? {} : { cache: options.cache }),
    });
    const created = { aside, context, settings };
    this._made.set(options.name, created);
    return created;
  }

  /**
   * The cache-aside of a name for an eviction: the one already made, else one made from the
   * options of its `@Cacheable`. A pod that never read the name still drops the key from the
   * shared cache, where another pod put it.
   * @throws {DeveloperError} `leyyo.cache.aside.evict-unknown` when no `@Cacheable` has the name.
   */
  forEviction(name: string, where: string): Made {
    const made = this._made.get(name);
    if (made !== undefined) {
      return made;
    }
    const declared = this._declared.get(name);
    if (declared === undefined) {
      throw new DeveloperError(
        'leyyo.cache.aside.evict-unknown',
        `@CacheEvict '${name}' names no @Cacheable`,
        {
          name,
          target: where,
          hint: 'The key of an eviction is built like the key of its @Cacheable (its context fields and connection); without one in the process the key is unknown.',
          fix: `Name the @Cacheable of the values ${where} changes, or load its class in this process.`,
        },
      );
    }
    return this.of(declared, where);
  }

  /**
   * The key of a call: its arguments' part, then the values of the context fields, each encoded
   * so that no value can run into the next.
   * @see FIPS 180-4
   */
  keyOf(made: Made, id: string | number): string {
    if (made.context.length === 0) {
      return String(id);
    }
    const parts = made.context.map((token) => {
      const value = asl.find(token);
      if (value === undefined || value === null) {
        return '-';
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      // Personal data never shows in a key of the cache.
      return asl.isPii(token)
        ? `#${createHash('sha256').update(text).digest('hex').slice(0, 32)}`
        : encodeURIComponent(text);
    });
    return [encodeURIComponent(String(id)), ...parts].join('|');
  }

  /** Whether a `@Cacheable` made its cache-aside already. */
  get isUsed(): boolean {
    return this._made.size > 0;
  }

  $testReset(): void {
    this._made.clear();
  }
}

const asides = new CacheableAsides();

class CacheableDefaultsImpl implements CacheableDefaults {
  private _tokens: readonly Token<unknown>[] = [];

  get tokens(): readonly Token<unknown>[] {
    return this._tokens;
  }

  context(tokens: readonly Token<unknown>[]): void {
    if (asides.isUsed) {
      throw new DeveloperError(
        'leyyo.cache.aside.defaults-late',
        'cacheableDefaults.context(...) is set after a @Cacheable was called',
        {
          hint: 'The keys of the calls before it were made without these context fields.',
          fix: 'Set cacheableDefaults.context(...) at the start, before the first call of a @Cacheable method (e.g. where the application is set up).',
        },
      );
    }
    this._tokens = [...tokens];
  }

  $testReset(): void {
    this._tokens = [];
  }
}

/** The context fields every `@Cacheable` without its own `context` takes (nvl-1074). */
export const cacheableDefaults: CacheableDefaults = new CacheableDefaultsImpl();
// The cache-asides of a test go with the test's resets; their values stay in the cache.
testResets.register('leyyo.cache.aside.cacheables', () => {
  asides.$testReset();
  cacheableDefaults.$testReset();
});

/** The key a call of a method without `key` gets. */
function defaultKeyOf(call: MethodCall<{ readonly name: string }>): string {
  const [first, ...rest] = call.args;
  if (call.args.length === 0) {
    return '-';
  }
  if (rest.length === 0 && (typeof first === 'string' || typeof first === 'number')) {
    return String(first);
  }
  const where = `${call.cls.name}.${call.member}`;
  throw new DeveloperError('leyyo.cache.aside.no-key', `${where} needs the key of its calls`, {
    name: call.options.name,
    target: where,
    hint: 'Without key, only a method of one string or number argument (or none) is keyed by its arguments.',
    fix: `Give the key: @Cacheable({ name: '${call.options.name}', key: (a, b) => \`\${a}:\${b}\` }).`,
  });
}

/** The key a call of `@CacheEvict` without `key` drops: its first argument, the id of a write. */
function evictKeyOf(call: MethodCall<{ readonly name: string }>): string {
  const first = call.args[0];
  return typeof first === 'string' || typeof first === 'number'
    ? String(first)
    : defaultKeyOf(call);
}

/** The answer of a method as a promise, or a developer error for one that gives none. */
function asyncOf(call: MethodCall<unknown>, result: unknown, decorator: string): Promise<unknown> {
  if (!(result instanceof Promise)) {
    const where = `${call.cls.name}.${call.member}`;
    throw new DeveloperError(
      'leyyo.cache.aside.not-async',
      `${decorator} needs a method that returns a promise: ${where}`,
      {
        target: where,
        hint: 'A cached value comes from the cache or its source asynchronously.',
        fix: `Make ${call.member} async.`,
      },
    );
  }
  return result;
}

const cacheableDef = defineMethodInterceptor<CacheableOptions>({
  fqn: FQN.of('Cacheable'),
  validate: (options) => {
    asides.declare(options);
  },
  around: (call, next) => {
    const where = `${call.cls.name}.${call.member}`;
    const key = call.options.key;
    const id = key === undefined ? defaultKeyOf(call) : key(...(call.args as never[]));
    const made = asides.of(call.options, where);
    return made.aside.read(asides.keyOf(made, id), () => asyncOf(call, next(), '@Cacheable'));
  },
});

const cacheEvictDef = defineMethodInterceptor<CacheEvictOptions>({
  fqn: FQN.of('CacheEvict'),
  repeat: 'multiple',
  around: async (call, next) => {
    // Resolved before the method runs: an unknown name fails the call before its write is done.
    const made = asides.forEviction(call.options.name, `${call.cls.name}.${call.member}`);
    const result = await asyncOf(call, next(), '@CacheEvict');
    const key = call.options.key;
    const keys = key === undefined ? evictKeyOf(call) : key(...(call.args as never[]));
    const ids = (Array.isArray(keys) ? keys : [keys]) as readonly (string | number)[];
    await made.aside.forget(ids.map((i) => asides.keyOf(made, i)));
    return result;
  },
});

/**
 * Keeps the answers of an async method in a cache-aside (the leyyo `cas` rule): a call takes the
 * cache first, then its entry of "not found" (an `undefined` answer), then the method, and calls
 * at the same time with one key run the method once. The key comes from the arguments and from
 * the call's context: `@Cacheable({ name: 'fx-rate' }) rate(pair: string)`, `key` for a method of
 * other arguments, `context` for what the answer depends on beside them (the tenant, the
 * language). The method must answer the same for the same key. A cache that is down only costs a
 * call of the method.
 * @throws {DeveloperError} `leyyo.cache.aside.no-key`, `leyyo.cache.aside.not-async` and
 * `leyyo.cache.aside.cacheable-conflict` at the first call.
 */
export const Cacheable = cacheableDef.factory((options: CacheableOptions) =>
  cacheableDef.decorate(options),
);

/**
 * Drops the values of a `@Cacheable` after the method succeeded (a write of the source):
 * `@CacheEvict({ name: 'fx-rate' }) setRate(pair: string, rate: FxRate)` drops the key `pair`,
 * `key` gives others (one or several). The context fields of the `@Cacheable` are read in this
 * call, so it drops the entry of the caller's tenant or language; values of other contexts end with
 * their TTL. A drop also retires the key, so a read that started before the write cannot put the
 * old value back. A method that fails drops nothing.
 * @throws {DeveloperError} `leyyo.cache.aside.no-key` and `leyyo.cache.aside.not-async` at the
 * first call.
 */
export const CacheEvict = cacheEvictDef.factory((options: CacheEvictOptions) =>
  cacheEvictDef.decorate(options),
);
