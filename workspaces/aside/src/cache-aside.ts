import { DeveloperError } from '@leyyo/core';
import { cache, CacheUnavailableError, type CacheBase } from '@leyyo/cache';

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
}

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
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Cache-aside with negative entries (the `cas` rule) for one kind of value: a read takes the
 * cache first, then its entry of "not found", then the loader, and keeps what the loader
 * answered, a missing value too, so a missing id never reaches the source again and again.
 * Values are kept as JSON.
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
 * its error. An unavailable cache only costs a load; a failing load keeps nothing (`cas.1.6`).
 */
export class CacheAside<T> {
  /** The first part of its keys. */
  readonly name: string;
  private readonly _options: CacheAsideOptions<T>;
  private readonly _ttl: number;
  private readonly _missingTtl: number;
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
  }

  /**
   * The value of an id: from the cache, or from the loader.
   * @throws {Error} what the loader throws.
   */
  async read(id: string): Promise<T | undefined> {
    const connection = cache.get(this._options.cache);
    const cached = await this._get(connection, this._key(id));
    if (cached !== undefined) {
      return this._decode(cached);
    }
    return this._loadOne(connection, id);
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
      const running = this._flights.get(id);
      if (value !== undefined) {
        result.set(id, this._decode(value));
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
        await Promise.all(
          rest.map(async (id) => {
            result.set(id, await this._loadOne(connection, id));
          }),
        );
      } else {
        const found = await this._loadBatch(connection, rest, loadMany);
        for (const id of rest) {
          result.set(id, found.get(id));
        }
      }
    }
    await Promise.all(waiting);
    return result;
  }

  /**
   * The value a secondary key leads to: through the cache's link to its id, or from the link's
   * loader, which keeps the link, the value and the reference of the id (`<name>:$:<id>`, its links), so
   * `forget` by id drops the links too. A link has no entry of "not found": a record added a
   * moment ago is found at once. A link whose value no longer has the key (a reference lost to
   * an unavailable cache) is dropped and loaded again.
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
      const value = this._decode(linked);
      if (value !== undefined && spec.keyOf(value) === key) {
        return value;
      }
      // The value no longer has the key: the link is stale.
      await this._delete([linkKey]);
    }
    const flight = `${link}\u0000${key}`;
    const running = this._linkFlights.get(flight);
    if (running !== undefined) {
      return running;
    }
    const loading = (async (): Promise<T | undefined> => {
      try {
        const value = await spec.load(key);
        if (value !== undefined) {
          const found = (this._options.idOf as (value: T) => string)(value);
          const valueKey = this._key(found);
          // The link (holding the full key of the value), the value and the reference of the id,
          // in one atomic command on Redis; `forget` drops them together.
          await this._setLinked(connection, {
            target: valueKey,
            value: JSON.stringify(value),
            links: [linkKey],
            ref: this._refKey(found),
          });
        }
        return value;
      } finally {
        this._linkFlights.delete(flight);
      }
    })();
    this._linkFlights.set(flight, loading);
    return loading;
  }

  /**
   * Forgets ids after a write of their source succeeded: an update, a delete, an insert or an
   * upsert alike (`cas.1.4`), since a value and its entry of "not found" share the key; the links
   * of each id go with it, through its reference. The next
   * read takes the new state from the loader. An unavailable cache is skipped: its entries end
   * with their TTL.
   */
  async forget(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const refs = this._options.links === undefined ? [] : ids.map((id) => this._refKey(id));
    try {
      // One atomic command on Redis: the references with their links, and the values.
      await cache.get(this._options.cache).purge(
        refs,
        ids.map((id) => this._key(id)),
      );
    } catch (e) {
      if (!(e instanceof CacheUnavailableError)) {
        throw e;
      }
    }
  }

  /** Follows a link; an unavailable cache answers nothing, so the loader runs. */
  private async _follow(connection: CacheBase, linkKey: string): Promise<string | undefined> {
    try {
      return await connection.follow(linkKey);
    } catch (e) {
      if (e instanceof CacheUnavailableError) {
        return undefined;
      }
      throw e;
    }
  }

  /** Writes a value with its links and their reference; an unavailable cache is skipped. */
  private async _setLinked(
    connection: CacheBase,
    link: { target: string; value: string; links: readonly string[]; ref: string },
  ): Promise<void> {
    try {
      await connection.setLinked(link, this._ttl);
    } catch (e) {
      if (!(e instanceof CacheUnavailableError)) {
        throw e;
      }
    }
  }

  private async _delete(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    try {
      await cache.get(this._options.cache).delete(keys);
    } catch (e) {
      if (!(e instanceof CacheUnavailableError)) {
        throw e;
      }
    }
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

  private _decode(value: string): T | undefined {
    return value === MISSING ? undefined : (JSON.parse(value) as T);
  }

  /** Loads one id, joining a load of it that runs already. */
  private _loadOne(connection: CacheBase, id: string): Promise<T | undefined> {
    const running = this._flights.get(id);
    if (running !== undefined) {
      return running;
    }
    const loading = (async (): Promise<T | undefined> => {
      try {
        const value = await this._options.load(id);
        await this._keep(connection, [[id, value]]);
        return value;
      } finally {
        this._flights.delete(id);
      }
    })();
    this._flights.set(id, loading);
    return loading;
  }

  /** Loads ids together; each is in flight meanwhile, so a single read of one waits for it. */
  private async _loadBatch(
    connection: CacheBase,
    ids: readonly string[],
    loadMany: (ids: readonly string[]) => Promise<ReadonlyMap<string, T>>,
  ): Promise<ReadonlyMap<string, T>> {
    const batch = (async (): Promise<ReadonlyMap<string, T>> => {
      const found = await loadMany(ids);
      await this._keep(
        connection,
        ids.map((id) => [id, found.get(id)]),
      );
      return found;
    })();
    for (const id of ids) {
      const one = batch
        .then((found) => found.get(id))
        .finally(() => {
          this._flights.delete(id);
        });
      // A failing batch rejects its caller; the waiting single reads get the same error.
      one.catch(() => undefined);
      this._flights.set(id, one);
    }
    return batch;
  }

  /** A cache read; an unavailable cache answers nothing, so the loader runs. */
  private async _get(connection: CacheBase, key: string): Promise<string | undefined> {
    try {
      return await connection.get(key);
    } catch (e) {
      if (e instanceof CacheUnavailableError) {
        return undefined;
      }
      throw e;
    }
  }

  private async _getMany(
    connection: CacheBase,
    keys: readonly string[],
  ): Promise<(string | undefined)[]> {
    try {
      return await connection.getMany(keys);
    } catch (e) {
      if (e instanceof CacheUnavailableError) {
        return keys.map(() => undefined);
      }
      throw e;
    }
  }

  /** Keeps what the loader answered: the values, and "not found" for the missing ones. */
  private async _keep(
    connection: CacheBase,
    entries: readonly (readonly [string, T | undefined])[],
  ): Promise<void> {
    const found: [string, string][] = [];
    const missing: [string, string][] = [];
    for (const [id, value] of entries) {
      if (value === undefined) {
        missing.push([this._key(id), MISSING]);
      } else {
        found.push([this._key(id), JSON.stringify(value)]);
      }
    }
    try {
      await Promise.all([
        found.length === 0 ? undefined : connection.setMany(found, this._ttl),
        missing.length === 0 ? undefined : connection.setMany(missing, this._missingTtl),
      ]);
    } catch (e) {
      // The value was read; a cache that is down only means the next read loads it again.
      if (!(e instanceof CacheUnavailableError)) {
        throw e;
      }
    }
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
