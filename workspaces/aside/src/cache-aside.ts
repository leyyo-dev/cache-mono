import { BaseError, DeveloperError, logger } from '@leyyo/core';
import {
  cache,
  CacheConflictError,
  CacheQuotaError,
  CacheServerError,
  CacheTimeoutError,
  CacheUnavailableError,
  type CacheBase,
} from '@leyyo/cache';

/** What a cache-aside is made of: where it keeps its values, how it loads them, how long. */
export interface CacheAsideOptions<T> {
  /**
   * The first part of its keys, kebab-case (`fx-rate`); a value is kept under `<name>:@:{<id>}`,
   * under the prefix of the connection.
   */
  readonly name: string;
  /** Loads the value of one id from its source; `undefined` when there is none. */
  readonly load: (id: string) => Promise<T | undefined>;
  /**
   * Loads several ids at once; a map of those found, an id left out is missing. Without it a
   * read of several ids calls `load` for each of them.
   */
  readonly loadMany?: (ids: readonly string[]) => Promise<ReadonlyMap<string, T>>;
  /**
   * Secondary keys (a code, an email): how to load a value by each, and the key of a value.
   * `readBy('code', 'ABC')` keeps a link from the key to the id. Needs `idOf`.
   */
  readonly links?: Readonly<Record<string, CacheAsideLink<T>>>;
  /** The id of a value, for the links. */
  readonly idOf?: (value: T) => string;
  /** The cache connection; `main` when left out. */
  readonly cache?: string;
  /** How long a found value stays; 600 (10 minutes) by default (`cas.1.5`). */
  readonly ttlSeconds?: number;
  /** How long "not found" stays; 300 (5 minutes) by default. */
  readonly missingTtlSeconds?: number;
  /**
   * How far the clocks of two pods may be apart; 1000 by default. Revisions are the wall clock
   * of each pod: `forget` retires with its time plus this much, so a load that started before it
   * on a pod whose clock runs ahead by up to this much still cannot put the old value back. A
   * load that starts within this time after a `forget` is answered but not kept. With clocks
   * further apart than this, such a load wins over the `forget` until the TTL ends.
   */
  readonly clockSkewMs?: number;
  /**
   * Turns a value into the text kept in the cache; tagged JSON by default, which keeps `Date` and
   * `bigint` (`cacheAsideCodec.serialize`). The text never starts with `!` (the mark of "not
   * found") or `\x01`.
   */
  readonly serialize?: (value: T) => string;
  /** Turns the kept text back into a value; the reverse of `serialize`. */
  readonly deserialize?: (text: string) => T;
}

/** The tag of a `Date` in the default codec: `{ "$leyyo:date": "<ISO time>" }`. */
const DATE_TAG = '$leyyo:date';
/** The tag of a `bigint` in the default codec: `{ "$leyyo:bigint": "<digits>" }`. */
const BIGINT_TAG = '$leyyo:bigint';

/**
 * The default codec of a cache-aside: JSON in which a `Date` is `{ "$leyyo:date": iso }` and a
 * `bigint` is `{ "$leyyo:bigint": "123" }`, so both come back as they went in. An object with
 * exactly one of these keys is read back as that type.
 */
export interface CacheAsideCodec {
  /** The tagged JSON of a value. */
  serialize(value: unknown): string;
  /** The value of a tagged JSON text. */
  deserialize(text: string): unknown;
}

class CacheAsideCodecImpl implements CacheAsideCodec {
  serialize(value: unknown): string {
    return JSON.stringify(value, function (this: Record<string, unknown>, key, v: unknown) {
      // `Date.prototype.toJSON` ran already: the holder still has the Date itself.
      const raw = this[key];
      if (raw instanceof Date) {
        return { [DATE_TAG]: raw.toISOString() };
      }
      if (typeof v === 'bigint') {
        return { [BIGINT_TAG]: v.toString() };
      }
      return v;
    });
  }

  deserialize(text: string): unknown {
    return JSON.parse(text, (_key, v: unknown) => {
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        const entries = Object.entries(v);
        const [tag, tagged] = entries.length === 1 ? (entries[0] ?? []) : [];
        if (tag === DATE_TAG && typeof tagged === 'string') {
          return new Date(tagged);
        }
        if (tag === BIGINT_TAG && typeof tagged === 'string') {
          return BigInt(tagged);
        }
      }
      return v;
    });
  }
}

/** The default codec of a cache-aside (tagged JSON keeping `Date` and `bigint`). */
export const cacheAsideCodec: CacheAsideCodec = new CacheAsideCodecImpl();

const log = logger.named('leyyo.cache.CacheAside');

/** A secondary key of a cache-aside. */
export interface CacheAsideLink<T> {
  /** Loads the value of a key from its source; `undefined` when there is none. */
  readonly load: (key: string) => Promise<T | undefined>;
  /** The key of a value: a link is used only while the value still has its key. */
  readonly keyOf: (value: T) => string;
}

/** What a key holds when its source has no value. JSON never starts with it. */
const MISSING = '!';
const TTL_SECONDS = 600;
const MISSING_TTL_SECONDS = 300;
const CLOCK_SKEW_MS = 1000;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The failures of a cache that cache-aside goes past: the cache only saves reads, so a cache that
 * is down, slow, at a limit, refusing a command or losing a write race costs a load, never a read.
 */
const CACHE_FAILURES = [
  CacheUnavailableError,
  CacheTimeoutError,
  CacheQuotaError,
  CacheConflictError,
  CacheServerError,
] as const;

/**
 * Cache-aside with negative entries (the `cas` rule) for one kind of value: a read takes the
 * cache first, then its entry of "not found", then the loader, and keeps what the loader
 * answered, a missing value too, so a missing id never reaches the source again and again.
 * Values are kept as tagged JSON (`cacheAsideCodec`: `Date` and `bigint` come back as they were),
 * or with the `serialize` / `deserialize` of the options.
 *
 * ```ts
 * const rates = new CacheAside<FxRate>({
 *   name: 'fx-rate',
 *   load: (id) => fxRemote.rate(id),
 *   ttlSeconds: 300,
 * });
 * const rate = await rates.read('USD-TRY');
 * await rates.forget(['USD-TRY']); // after a write of the source
 *
 * const products = new CacheAside<Product>({
 *   name: 'product',
 *   load: (id) => productStore.find(id),
 *   idOf: (p) => p.id,
 *   links: { code: { load: (code) => productStore.findByCode(code), keyOf: (p) => p.code } },
 * });
 * await products.readBy('code', 'ABC-1');
 * await products.forget(['42']); // after any write of product 42, its code changed or not
 * ```
 *
 * Reads of one id at the same time in the process call the loader once and share its answer and
 * its error. A failing cache (down, slow, at a limit) only costs a load; a failing load keeps
 * nothing (`cas.1.6`).
 */
export class CacheAside<T> {
  /** The first part of its keys. */
  readonly name: string;
  private readonly _options: CacheAsideOptions<T>;
  private readonly _ttl: number;
  private readonly _missingTtl: number;
  private readonly _clockSkewMs: number;
  /** The loads running, by id: one per id at a time in the process. */
  private readonly _flights = new Map<string, Promise<T | undefined>>();
  /** The loads by a secondary key running, by link and key. */
  private readonly _linkFlights = new Map<string, Promise<T | undefined>>();

  /**
   * Makes the cache-aside of one kind of value; the connection is looked up at each call, so it
   * may be attached later.
   * @throws {DeveloperError} `leyyo.cache.aside.invalid-name`, `leyyo.cache.aside.invalid-ttl`,
   * `leyyo.cache.aside.no-id-of`.
   */
  constructor(options: CacheAsideOptions<T>) {
    if (!NAME.test(options.name)) {
      throw new DeveloperError(
        'leyyo.cache.aside.invalid-name',
        'A cache-aside name is kebab-case',
        {
          name: options.name,
          hint: 'The name is the first part of every key of the cache-aside; keys are kebab-case segments joined with a colon (nam.11.1).',
          fix: "Give a kebab-case name: new CacheAside({ name: 'fx-rate', load }).",
        },
      );
    }
    for (const link of Object.keys(options.links ?? {})) {
      if (!NAME.test(link)) {
        throw new DeveloperError('leyyo.cache.aside.invalid-name', 'A link name is kebab-case', {
          name: options.name,
          link,
          hint: 'A link name is a segment of the keys of its links (<name>:#<link>:<key>).',
          fix: 'Give the link a kebab-case name: links: { code: { load: (code) => store.findByCode(code), keyOf: (v) => v.code } }.',
        });
      }
    }
    if (options.links !== undefined && options.idOf === undefined) {
      throw new DeveloperError('leyyo.cache.aside.no-id-of', 'Links need the id of a value', {
        name: options.name,
        hint: 'A link keeps the id its key leads to, so the value is kept once, under its id.',
        fix: `Tell how to find the id: new CacheAside({ name: '${options.name}', load, idOf: (v) => v.id, links }).`,
      });
    }
    this.name = options.name;
    this._options = options;
    this._ttl = this._ttlOf(options.ttlSeconds, TTL_SECONDS, 'ttlSeconds');
    this._missingTtl = this._ttlOf(
      options.missingTtlSeconds,
      MISSING_TTL_SECONDS,
      'missingTtlSeconds',
    );
    this._clockSkewMs = this._clockSkewOf(options.clockSkewMs);
  }

  /**
   * The value of an id: from the cache, or from the loader; `load` replaces the loader of the
   * options for this read (`@Cacheable` loads by calling the method with the call's arguments).
   * @throws {Error} what the loader throws.
   */
  async read(id: string, load?: () => Promise<T | undefined>): Promise<T | undefined> {
    const connection = cache.get(this._options.cache);
    const key = this._key(id);
    const cached = await this._get(connection, key);
    const decoded = cached === undefined ? undefined : this._decode(key, cached);
    if (decoded !== undefined) {
      return decoded.value;
    }
    return this._loadOne(connection, id, load);
  }

  /**
   * The values of several ids, in one cache read and one call of `loadMany` for the ids the cache
   * does not answer; a missing one is `undefined` in the map.
   * @throws {Error} what the loader throws.
   */
  async readMany(ids: readonly string[]): Promise<Map<string, T | undefined>> {
    const connection = cache.get(this._options.cache);
    const unique = [...new Set(ids)];
    const result = new Map<string, T | undefined>();
    const cached = await this._getMany(
      connection,
      unique.map((id) => this._key(id)),
    );
    const waiting: Promise<void>[] = [];
    const rest: string[] = [];
    unique.forEach((id, index) => {
      const value = cached[index];
      // A text that cannot be read is a miss, like no text.
      const decoded = value === undefined ? undefined : this._decode(this._key(id), value);
      const running = this._flights.get(id);
      if (decoded !== undefined) {
        result.set(id, decoded.value);
      } else if (running !== undefined) {
        waiting.push(
          running.then((v) => {
            result.set(id, v);
          }),
        );
      } else {
        rest.push(id);
      }
    });
    if (rest.length > 0) {
      const loadMany = this._options.loadMany;
      if (loadMany === undefined) {
        waiting.push(
          ...rest.map(async (id) => {
            result.set(id, await this._loadOne(connection, id));
          }),
        );
      } else {
        waiting.push(
          this._loadBatch(connection, rest, loadMany).then((found) => {
            for (const id of rest) {
              result.set(id, found.get(id));
            }
          }),
        );
      }
    }
    // Every promise has its handler at once: a failing load never leaves a joined one unhandled.
    const settled = await Promise.allSettled(waiting);
    const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (failed !== undefined) {
      throw failed.reason;
    }
    return result;
  }

  /**
   * The value a secondary key leads to: through the cache's link to its id, or from the link's
   * loader, which keeps the link, the value and the reference of the id (`<name>:$:<id>`, its links), so
   * `forget` by id drops the links too. A link whose value no longer has the key (a reference lost to
   * an unavailable cache) is dropped and loaded again.
   *
   * A key the loader answers "not found" for is kept as an entry of "not found"
   * (`<name>:!<link>:<key>`, `missingTtlSeconds`) holding the time its load started, so the
   * source is not asked again and again (`cas.1.1`). A key cannot tell which id it will lead to,
   * so every `forget` (an insert among them) moves the mark of the cache-aside (`<name>:!`) to its
   * time, and an entry of "not found" older than the mark is a miss: a record added a moment ago
   * is found at once. A failing loader keeps nothing; reads of one key at the same time in the
   * process call the loader once.
   * @throws {DeveloperError} `leyyo.cache.aside.unknown-link`.
   * @throws {Error} what the loader throws.
   */
  async readBy(link: string, key: string): Promise<T | undefined> {
    const spec = this._linkOf(link);
    const connection = cache.get(this._options.cache);
    const linkKey = this._linkKey(link, key);
    // The link holds the full key of the value: one command reads both on Redis.
    // A link whose value is gone is removed on the way.
    const linked = await this._follow(connection, linkKey);
    if (linked !== undefined) {
      // A value that cannot be read leaves the link stale too: it is loaded again.
      const value = this._decode(linkKey, linked)?.value;
      if (value !== undefined && spec.keyOf(value) === key) {
        return value;
      }
      // The value no longer has the key: the link is stale.
      await this._delete([linkKey]);
    } else if (await this._isKnownMissing(connection, link, key)) {
      return undefined;
    }
    const flight = `${link}\u0000${key}`;
    const running = this._linkFlights.get(flight);
    if (running !== undefined) {
      return running;
    }
    // The start of the load: a `forget` after it retires the id with a higher revision, so this
    // load can no longer put the old value back.
    const revision = Date.now();
    // The loader runs in a callback: one that throws at once rejects this flight, which is set
    // before it ends and removed when it does, so a failure is never kept for the key.
    const loading: Promise<T | undefined> = Promise.resolve()
      .then(() => spec.load(key))
      .then(async (value) => {
        if (value !== undefined) {
          const found = (this._options.idOf as (value: T) => string)(value);
          // The link (holding the full key of the value), the value and the reference of the id,
          // in one atomic command on Redis; `forget` drops them together.
          await this._setLinked(connection, {
            target: this._key(found),
            value: this._encode(value),
            links: [linkKey],
            ref: this._refKey(found),
            revision,
          });
        } else {
          await this._keepMissing(connection, link, key, revision);
        }
        return value;
      })
      .finally(() => {
        // `forget` may have dropped this flight and a newer one may run.
        if (this._linkFlights.get(flight) === loading) {
          this._linkFlights.delete(flight);
        }
      });
    this._linkFlights.set(flight, loading);
    return loading;
  }

  /**
   * Forgets ids after a write of their source succeeded: an update, a delete, an insert or an
   * upsert alike (`cas.1.4`), since a value and its entry of "not found" share the key; the links
   * of each id go with it, through its reference. The next
   * read takes the new state from the loader. A key is retired with the time of the call plus
   * `clockSkewMs` as its revision, and every load writes with the time it started (`setIfNewer`), so a load that began
   * before the write can no longer put the old value back, also through a link (`readBy`); a read
   * after `forget` starts a load of its own instead of joining the one that runs. The loads by a
   * secondary key are all left behind, since a key may lead to any id, and with links every entry
   * of "not found" of a link written before the call becomes a miss (the mark `<name>:!` moves to
   * the time of the call), so an inserted record is found by its keys at once. A cache that fails (down,
   * slow, at a limit, refusing the command) is skipped (and logged): its entries end with their
   * TTL.
   */
  async forget(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    for (const id of ids) {
      this._flights.delete(id);
    }
    // A running `readBy` may have read the old record; the next one loads again.
    this._linkFlights.clear();
    // One more than now: a load that started in this millisecond may have read the old record;
    // plus the clock skew: a load of a pod whose clock runs ahead started before it too.
    const revision = Date.now() + 1 + this._clockSkewMs;
    const connection = cache.get(this._options.cache);
    const refs = this._options.links === undefined ? [] : ids.map((id) => this._refKey(id));
    try {
      await Promise.all([
        // One atomic command on Redis: the references with their links.
        refs.length === 0 ? undefined : connection.purge(refs, []),
        // Every entry of "not found" of a link written before now is a miss from now on: the
        // written record may carry any key. The mark keeps the highest time, also across pods.
        this._options.links === undefined
          ? undefined
          : connection.setIfNewer(this._markKey(), String(revision), revision, this._missingTtl),
        ...ids.map((id) =>
          connection.retire(this._key(id), revision, Math.max(this._ttl, this._missingTtl)),
        ),
      ]);
    } catch (e) {
      if (!this._isCacheFailure(e)) {
        throw e;
      }
      log.warn('cache failed, forget skipped; entries end with their TTL', e, {
        name: this.name,
        ids: ids.length,
      });
    }
  }

  /**
   * Whether the cache holds an entry of "not found" for a key of a link, written after the last
   * `forget` (the mark); an unavailable cache answers no, so the loader runs.
   */
  private async _isKnownMissing(
    connection: CacheBase,
    link: string,
    key: string,
  ): Promise<boolean> {
    const [entry, mark] = await this._getMany(connection, [
      this._missingLinkKey(link, key),
      this._markKey(),
    ]);
    const written = this._revisionOf(entry);
    if (written === undefined) {
      return false;
    }
    return written >= (this._revisionOf(mark) ?? 0);
  }

  /**
   * Keeps "not found" for a key of a link, with the time its load started; a load that a `forget`
   * overtook writes too, but the mark makes its entry a miss. A failing cache is skipped.
   */
  private async _keepMissing(
    connection: CacheBase,
    link: string,
    key: string,
    revision: number,
  ): Promise<void> {
    await this._unlessDown(
      () =>
        connection.set(
          this._missingLinkKey(link, key),
          `${MISSING}${String(revision)}`,
          this._missingTtl,
        ),
      undefined,
    );
  }

  /**
   * The time an entry of "not found" (`!<time>`) or the mark (`<time>`) holds; `undefined` for
   * no text or a text of another form.
   */
  private _revisionOf(text: string | undefined): number | undefined {
    if (text === undefined) {
      return undefined;
    }
    const digits = text.startsWith(MISSING) ? text.slice(MISSING.length) : text;
    if (!/^\d+$/.test(digits)) {
      return undefined;
    }
    const revision = Number(digits);
    return Number.isSafeInteger(revision) ? revision : undefined;
  }

  /** Follows a link; an unavailable cache answers nothing, so the loader runs. */
  private async _follow(connection: CacheBase, linkKey: string): Promise<string | undefined> {
    return this._unlessDown(() => connection.follow(linkKey), undefined);
  }

  /**
   * Writes a value with its links and their reference, unless a `forget` after `revision` retired
   * the value; a failing cache is skipped.
   */
  private async _setLinked(
    connection: CacheBase,
    link: {
      target: string;
      value: string;
      links: readonly string[];
      ref: string;
      revision: number;
    },
  ): Promise<void> {
    await this._unlessDown(() => connection.setLinked(link, this._ttl), undefined);
  }

  private async _delete(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    await this._unlessDown(() => cache.get(this._options.cache).delete(keys), undefined);
  }

  /**
   * The key of a value: `<name>:@:{<id>}`. `@` marks a value, `#` a link and `$` a reference; the
   * id and the key of a link are encoded, so the marks, `:` and braces never come from them. The
   * braces are a hash tag: on a Redis Cluster (or a proxy with `hash_tag`) a value and its
   * reference share a slot.
   */
  private _key(id: string): string {
    return `${this.name}:@:{${encodeURIComponent(id)}}`;
  }

  /**
   * The key of a link: `<name>:#<link>:<key>`, holding the id. `#` never comes from a link name
   * (kebab-case) or a key (encoded), so a link never meets a value or a reference.
   */
  private _linkKey(link: string, key: string): string {
    return `${this.name}:#${link}:${encodeURIComponent(key)}`;
  }

  /**
   * The key of the entry of "not found" of a link: `<name>:!<link>:<key>`, holding `!<time>`, the
   * time its load started. `!` never comes from a link name or a key (encoded).
   */
  private _missingLinkKey(link: string, key: string): string {
    return `${this.name}:!${link}:${encodeURIComponent(key)}`;
  }

  /**
   * The key of the mark: `<name>:!`, the time of the last `forget`; an entry of "not found" of a
   * link older than it is a miss.
   */
  private _markKey(): string {
    return `${this.name}:!`;
  }

  /** The key of the reference of an id: `<name>:$:{<id>}`, the set of its links. */
  private _refKey(id: string): string {
    return `${this.name}:$:{${encodeURIComponent(id)}}`;
  }

  private _linkOf(link: string): CacheAsideLink<T> {
    const spec = this._options.links?.[link];
    if (spec === undefined) {
      throw new DeveloperError(
        'leyyo.cache.aside.unknown-link',
        `${this.name} has no link ${link}`,
        {
          name: this.name,
          link,
          links: Object.keys(this._options.links ?? {}),
          hint: 'A secondary key is read only through a link given when the cache-aside is made.',
          fix: `Add it: new CacheAside({ name: '${this.name}', load, idOf, links: { ${link}: { load: (key) => store.find(key), keyOf: (v) => v.${link} } } }).`,
        },
      );
    }
    return spec;
  }

  /**
   * The value of a kept text, `{ value: undefined }` for "not found"; `undefined`, with a warning,
   * for a text that cannot be read (corrupt, or written by something else), which is a miss: the
   * loader runs and its answer replaces the text.
   */
  private _decode(key: string, text: string): { value: T | undefined } | undefined {
    if (text === MISSING) {
      return { value: undefined };
    }
    const deserialize = this._options.deserialize;
    try {
      return {
        value:
          deserialize === undefined ? (cacheAsideCodec.deserialize(text) as T) : deserialize(text),
      };
    } catch (e) {
      log.warn('a cached value cannot be read; it is loaded again', BaseError.cast(e), {
        name: this.name,
        key,
      });
      return undefined;
    }
  }

  private _encode(value: T): string {
    const serialize = this._options.serialize;
    const text = serialize === undefined ? cacheAsideCodec.serialize(value) : serialize(value);
    if (text.startsWith(MISSING)) {
      throw new DeveloperError(
        'leyyo.cache.aside.reserved-value',
        'A serialized value does not start with !',
        {
          name: this.name,
          hint: 'A kept text that starts with ! is the entry of "not found"; the value would read back as missing.',
          fix: 'Make serialize return text that starts with another character, e.g. JSON (serialize: (v) => JSON.stringify(v)).',
        },
      );
    }
    return text;
  }

  /** Loads one id, joining a load of it that runs already. */
  private _loadOne(
    connection: CacheBase,
    id: string,
    load?: () => Promise<T | undefined>,
  ): Promise<T | undefined> {
    const running = this._flights.get(id);
    if (running !== undefined) {
      return running;
    }
    const revision = Date.now();
    const loading: Promise<T | undefined> = (async (): Promise<T | undefined> => {
      const value = await (load === undefined ? this._options.load(id) : load());
      await this._keep(connection, [[id, value]], revision);
      return value;
    })().finally(() => {
      // `forget` may have dropped this flight and a newer one may run.
      if (this._flights.get(id) === loading) {
        this._flights.delete(id);
      }
    });
    this._flights.set(id, loading);
    return loading;
  }

  /** Loads ids together; each is in flight meanwhile, so a single read of one waits for it. */
  private async _loadBatch(
    connection: CacheBase,
    ids: readonly string[],
    loadMany: (ids: readonly string[]) => Promise<ReadonlyMap<string, T>>,
  ): Promise<ReadonlyMap<string, T>> {
    const revision = Date.now();
    const batch = (async (): Promise<ReadonlyMap<string, T>> => {
      const found = await loadMany(ids);
      await this._keep(
        connection,
        ids.map((id) => [id, found.get(id)]),
        revision,
      );
      return found;
    })();
    for (const id of ids) {
      const one: Promise<T | undefined> = batch
        .then((found) => found.get(id))
        .finally(() => {
          if (this._flights.get(id) === one) {
            this._flights.delete(id);
          }
        });
      // A failing batch rejects its caller; the waiting single reads get the same error.
      one.catch(() => undefined);
      this._flights.set(id, one);
    }
    return batch;
  }

  /** A cache read; an unavailable cache answers nothing, so the loader runs. */
  private async _get(connection: CacheBase, key: string): Promise<string | undefined> {
    return this._unlessDown(() => connection.get(key), undefined);
  }

  private async _getMany(
    connection: CacheBase,
    keys: readonly string[],
  ): Promise<(string | undefined)[]> {
    return this._unlessDown(
      () => connection.getMany(keys),
      keys.map(() => undefined),
    );
  }

  /**
   * Keeps what the loader answered: the values, and "not found" for the missing ones, each only
   * when no `forget` came after the load started (`revision`, the start time).
   */
  private async _keep(
    connection: CacheBase,
    entries: readonly (readonly [string, T | undefined])[],
    revision: number,
  ): Promise<void> {
    const writes = entries.map(([id, value]) =>
      value === undefined
        ? ([this._key(id), MISSING, this._missingTtl] as const)
        : ([this._key(id), this._encode(value), this._ttl] as const),
    );
    // The value was read; a cache that is down only means the next read loads it again.
    await this._unlessDown(
      () =>
        Promise.all(
          writes.map(([key, text, ttl]) => connection.setIfNewer(key, text, revision, ttl)),
        ),
      undefined,
    );
  }

  /**
   * Runs a cache call; when the cache fails (`CACHE_FAILURES`: unavailable, no answer in time, a
   * limit, a refused command), answers `fallback` instead, so the source is read (or the write is
   * skipped). Every other error (a `DeveloperError`) is thrown.
   */
  private async _unlessDown<R, F>(work: () => Promise<R>, fallback: F): Promise<R | F> {
    try {
      return await work();
    } catch (e) {
      if (this._isCacheFailure(e)) {
        return fallback;
      }
      throw e;
    }
  }

  /** Whether an error is a failure of the cache that cache-aside goes past (`CACHE_FAILURES`). */
  private _isCacheFailure(e: unknown): boolean {
    return CACHE_FAILURES.some((c) => e instanceof c);
  }

  /**
   * @throws {DeveloperError} `leyyo.cache.aside.invalid-clock-skew` for a skew that is not a whole
   * number of milliseconds from 0 up.
   */
  private _clockSkewOf(given: number | undefined): number {
    if (given === undefined) {
      return CLOCK_SKEW_MS;
    }
    if (!Number.isSafeInteger(given) || given < 0) {
      throw new DeveloperError(
        'leyyo.cache.aside.invalid-clock-skew',
        'A clock skew is a whole number of milliseconds',
        {
          value: given,
          hint: 'forget retires its keys this far ahead of its own clock, so a load of a pod whose clock runs ahead cannot put an old value back.',
          fix: 'Give clockSkewMs as whole milliseconds, 0 or more: new CacheAside({ name, load, clockSkewMs: 1000 }), or leave it out for the default.',
        },
      );
    }
    return given;
  }

  private _ttlOf(given: number | undefined, fallback: number, option: string): number {
    if (given === undefined) {
      return fallback;
    }
    if (!Number.isSafeInteger(given) || given < 1) {
      throw new DeveloperError(
        'leyyo.cache.aside.invalid-ttl',
        'A TTL is a whole number of seconds',
        {
          option,
          value: given,
          hint: 'Every entry of cache-aside ends with its TTL, so a missed invalidation does not stay forever (cas.1.5).',
          fix: `Give ${option} as whole seconds, 1 or more: new CacheAside({ name, load, ${option}: 600 }), or leave it out for the default.`,
        },
      );
    }
    return given;
  }
}
