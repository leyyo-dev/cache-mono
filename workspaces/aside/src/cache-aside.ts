import {
  asl,
  backgroundWork,
  BaseError,
  DeveloperError,
  hub,
  logger,
  token,
  type StopWork,
} from '@leyyo/core';
import {
  cache,
  CacheConflictError,
  CacheQuotaError,
  CacheServerError,
  CacheTimeoutError,
  CacheUnavailableError,
  type CacheBase,
} from '@leyyo/cache';
import { FQN } from './leyyo/namespace.ts';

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
  /**
   * The cache connection; `main` when left out. `false` keeps the values only in the process
   * (`local`), for an application without a cache server.
   */
  readonly cache?: string | false;
  /**
   * A layer in the process in front of the cache: at most `maxEntries` ids, values and "not found"
   * alike, with the same TTLs; the least recently read leaves first. A read it answers reaches no
   * cache server.
   */
  readonly local?: CacheAsideLocal;
  /**
   * Clears the ids of a `forget` on every pod of the service: `forget` publishes them on `topic`
   * through `publish` (the broker of the application), and every pod hears the topic through the
   * hub of `@leyyo/core` (`hub.need('cache', topic, ...)`, broadcast) and drops them from its local
   * layer. Only with `local`: a cache server is shared already.
   */
  readonly broadcast?: CacheAsideBroadcast;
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
   * Where a load of an id is shared (single flight): `process` (the default) joins every read of
   * the id in the process; `request` only the reads of one call (its context of `asl` and the
   * forks of it), for a runtime where a promise of another request may not be awaited, such as
   * Cloudflare Workers (cache-18, `docs/edge.md`). Outside a call it is `process`.
   */
  readonly flightScope?: 'process' | 'request';
  /**
   * Turns a value into the text kept in the cache; tagged JSON by default, which keeps `Date` and
   * `bigint` (`cacheAsideCodec.serialize`). The text never starts with `!` (the mark of "not
   * found") or `\x01`.
   */
  readonly serialize?: (value: T) => string;
  /** Turns the kept text back into a value; the reverse of `serialize`. */
  readonly deserialize?: (text: string) => T;
}

/** The layer of a cache-aside in the process. */
export interface CacheAsideLocal {
  /** At most this many ids are kept; the least recently read leaves first. */
  readonly maxEntries: number;
}

/** What a `forget` publishes, so every pod drops the ids from its local layer. */
export interface CacheAsideForgotten {
  /** The name of the cache-aside. */
  readonly name: string;
  /** The ids forgotten. */
  readonly ids: readonly string[];
}

/** How a cache-aside tells the other pods of a `forget`. */
export interface CacheAsideBroadcast {
  /**
   * The topic of its `forget`s (`iam.snapshot-forgotten`, `nam.9.1`); every pod of the service
   * hears it through the hub, which the application connects to its broker
   * (`hub.useTopics(brokerHubTopics(broker))`).
   */
  readonly topic: string;
  /** Publishes on the topic: `(topic, data) => brokers.get().publish(topic, { data })`. */
  readonly publish: (topic: string, data: CacheAsideForgotten) => Promise<void>;
}

/** An entry of the local layer: a value or "not found" (`undefined`), until `expiresAt`. */
interface LocalEntry<T> {
  readonly value: T | undefined;
  readonly expiresAt: number;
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

/** The first and the longest wait before a `forget` a failing cache missed is tried again. */
const RETIRE_RETRY_MS = 1000;
const RETIRE_RETRY_MAX_MS = 30_000;

/** The most ids kept for those tries. */
const MAX_UNRETIRED = 10_000;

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

/** The loads running in one scope: by id, and by link and key. */
interface Flights<T> {
  readonly values: Map<string, Promise<T | undefined>>;
  readonly links: Map<string, Promise<T | undefined>>;
}

/** The loads of each cache-aside in one call (`flightScope: 'request'`), kept in its context. */
const REQUEST_FLIGHTS = token<Map<object, Flights<unknown>>>(FQN.of('RequestFlights'), {
  snapshot: 'omit',
});

/** A read of the cache server running; a `forget` of its id overtakes it. */
interface CacheRead {
  isOvertaken: boolean;
}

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
  /** The loads running in the process: one per id and one per link and key at a time. */
  private readonly _processFlights: Flights<T> = { values: new Map(), links: new Map() };
  /**
   * The `forget` calls so far: with `flightScope: 'request'` a `forget` cannot drop the loads of
   * other calls, so a load keeps its value locally only when no `forget` came during it.
   */
  private _forgets = 0;
  /** The local layer, least recently read first (a `Map` keeps the order of insertion). */
  private readonly _local = new Map<string, LocalEntry<T>>();
  /**
   * The reads of the cache server running, by id: a `forget` of the id marks them overtaken, so
   * the old value they bring is answered but never kept in the local layer.
   */
  private readonly _cacheReads = new Map<string, Set<CacheRead>>();
  private readonly _maxLocal: number;
  /** The ids a failing cache could not retire, with the revision of their `forget`. */
  private readonly _unretired = new Map<string, number>();
  private _cancelRetire: StopWork | undefined;
  /** Stops hearing the broadcast topic; set while it is heard. */
  private _unneed: (() => void) | undefined;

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
    this._maxLocal = this._checkLayers(options);
    this.name = options.name;
    this._options = options;
    this._ttl = this._ttlOf(options.ttlSeconds, TTL_SECONDS, 'ttlSeconds');
    this._missingTtl = this._ttlOf(
      options.missingTtlSeconds,
      MISSING_TTL_SECONDS,
      'missingTtlSeconds',
    );
    this._clockSkewMs = this._clockSkewOf(options.clockSkewMs);
    const broadcast = options.broadcast;
    if (broadcast !== undefined) {
      // Every pod hears every forget; a message of another cache-aside or of another shape is
      // skipped.
      this._unneed = hub.need('cache', broadcast.topic, (data) => {
        const forgotten = data as Partial<CacheAsideForgotten> | null;
        const ids = forgotten?.ids;
        if (
          forgotten?.name === this.name &&
          Array.isArray(ids) &&
          ids.every((id) => typeof id === 'string')
        ) {
          this._forgetLocal(ids);
        }
      });
    }
  }

  /**
   * Stops hearing the `broadcast` topic and empties the local layer; a cache-aside made for a
   * while (a test, a tenant's own) calls it when it is done, so its listener does not stay for the
   * life of the process. Reads after it still work, without the broadcast.
   */
  close(): void {
    this._unneed?.();
    this._unneed = undefined;
    this._cancelRetire?.();
    this._cancelRetire = undefined;
    this._unretired.clear();
    this._local.clear();
  }

  /**
   * The value of an id: from the cache, or from the loader; `load` replaces the loader of the
   * options for this read (`@Cacheable` loads by calling the method with the call's arguments).
   * @throws {Error} what the loader throws.
   */
  async read(id: string, load?: () => Promise<T | undefined>): Promise<T | undefined> {
    const local = this._readLocal(id);
    if (local !== undefined) {
      return local.value;
    }
    const connection = this._connection();
    const key = this._key(id);
    const [reading] = this._startCacheReads([id]);
    let cached: string | undefined;
    try {
      cached = connection === undefined ? undefined : await this._get(connection, key);
    } finally {
      this._endCacheReads([id], [reading]);
    }
    const decoded = cached === undefined ? undefined : this._decode(key, cached);
    if (decoded !== undefined) {
      // A `forget` during the read: the value may be old; answered, not kept.
      if (reading?.isOvertaken !== true) {
        this._keepLocal(id, decoded.value);
      }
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
    const connection = this._connection();
    const result = new Map<string, T | undefined>();
    const unique: string[] = [];
    for (const id of new Set(ids)) {
      const local = this._readLocal(id);
      if (local === undefined) {
        unique.push(id);
      } else {
        result.set(id, local.value);
      }
    }
    const readings = this._startCacheReads(unique);
    let cached: (string | undefined)[];
    try {
      cached =
        connection === undefined
          ? unique.map(() => undefined)
          : await this._getMany(
              connection,
              unique.map((id) => this._key(id)),
            );
    } finally {
      this._endCacheReads(unique, readings);
    }
    const waiting: Promise<void>[] = [];
    const rest: string[] = [];
    unique.forEach((id, index) => {
      const value = cached[index];
      // A text that cannot be read is a miss, like no text.
      const decoded = value === undefined ? undefined : this._decode(this._key(id), value);
      const running = this._flights.get(id);
      if (decoded !== undefined) {
        // A `forget` during the read: the value may be old; answered, not kept.
        if (readings[index]?.isOvertaken !== true) {
          this._keepLocal(id, decoded.value);
        }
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
    // Links need a cache (`leyyo.cache.aside.links-need-cache`), checked when it is made.
    const connection = this._cacheOfLinks();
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
    const linkFlights = this._linkFlights;
    const running = linkFlights.get(flight);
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
        if (linkFlights.get(flight) === loading) {
          linkFlights.delete(flight);
        }
      });
    linkFlights.set(flight, loading);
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
   * the time of the call), so an inserted record is found by its keys at once. The shared cache goes
   * first, then the local layers: a read between them would keep the old value it found there. A cache
   * that fails (down, slow, at a limit, refusing the command) is skipped (and logged), and the ids are
   * retired in the background once it answers, at the latest until their entries end with their TTL.
   */
  async forget(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    this._forgetLocal(ids);
    // A running `readBy` may have read the old record; the next one loads again.
    this._linkFlights.clear();
    const connection = this._connection();
    if (connection !== undefined) {
      await this._retireShared(connection, ids);
      // Also what a read meanwhile found in the shared cache before the ids were retired.
      this._forgetLocal(ids);
    }
    await this._announce(ids);
  }

  /** Retires ids in the shared cache; those a failing cache did not take are tried again. */
  private async _retireShared(connection: CacheBase, ids: readonly string[]): Promise<void> {
    // One more than now: a load that started in this millisecond may have read the old record;
    // plus the clock skew: a load of a pod whose clock runs ahead started before it too.
    const revision = Date.now() + 1 + this._clockSkewMs;
    try {
      await this._retire(connection, new Map(ids.map((id) => [id, revision])));
    } catch (e) {
      if (!this._isCacheFailure(e)) {
        throw e;
      }
      log.warn('cache failed, forget is tried again; entries end with their TTL', e, {
        name: this.name,
        ids: ids.length,
      });
      this._retireLater(ids, revision);
    }
  }

  /** Sends the commands of a `forget`, each id with its revision. */
  private async _retire(
    connection: CacheBase,
    revisions: ReadonlyMap<string, number>,
  ): Promise<void> {
    const ids = [...revisions.keys()];
    const newest = ids.reduce((top, id) => Math.max(top, revisions.get(id) ?? 0), 0);
    const refs = this._options.links === undefined ? [] : ids.map((id) => this._refKey(id));
    await Promise.all([
      // One atomic command on Redis: the references with their links.
      refs.length === 0 ? undefined : connection.purge(refs, []),
      // Every entry of "not found" of a link written before now is a miss from now on: the
      // written record may carry any key. The mark keeps the highest time, also across pods.
      this._options.links === undefined
        ? undefined
        : connection.setIfNewer(this._markKey(), String(newest), newest, this._missingTtl),
      ...ids.map((id) =>
        connection.retire(
          this._key(id),
          revisions.get(id) ?? newest,
          Math.max(this._ttl, this._missingTtl),
        ),
      ),
    ]);
  }

  /** Keeps ids the cache could not retire and plans the next try; past `MAX_UNRETIRED` the oldest go. */
  private _retireLater(ids: readonly string[], revision: number): void {
    for (const id of ids) {
      this._unretired.delete(id);
      this._unretired.set(id, revision);
    }
    for (const id of this._unretired.keys()) {
      if (this._unretired.size <= MAX_UNRETIRED) {
        break;
      }
      this._unretired.delete(id);
    }
    this._planRetire(RETIRE_RETRY_MS);
  }

  /** Plans one try to retire what is left, `waitMs` from now; one that is planned stays. */
  private _planRetire(waitMs: number): void {
    this._cancelRetire ??= backgroundWork.retryLater(
      'leyyo.cache.CacheAside.retire',
      waitMs,
      () => this._retireLeft(waitMs),
      { isPending: true },
    );
  }

  /** Retires what a failing cache left, or plans the next try with twice the wait. */
  private async _retireLeft(waitMs: number): Promise<void> {
    const oldest = Date.now() - Math.max(this._ttl, this._missingTtl) * 1000;
    for (const [id, revision] of this._unretired) {
      // Its old entry ended by itself.
      if (revision < oldest) {
        this._unretired.delete(id);
      }
    }
    const left = new Map(this._unretired);
    const connection = this._connection();
    try {
      if (left.size > 0 && connection !== undefined) {
        await this._retire(connection, left);
        for (const [id, revision] of left) {
          if (this._unretired.get(id) === revision) {
            this._unretired.delete(id);
          }
        }
        const ids = [...left.keys()];
        this._forgetLocal(ids);
        await this._announce(ids);
        log.info('the ids of a forget the cache missed are retired', {
          name: this.name,
          ids: ids.length,
        });
      }
    } catch (e) {
      if (!this._isCacheFailure(e)) {
        throw e;
      }
    } finally {
      this._cancelRetire = undefined;
      if (this._unretired.size > 0) {
        this._planRetire(Math.min(waitMs * 2, RETIRE_RETRY_MAX_MS));
      }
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
    await this._unlessDown(() => this._cacheOfLinks().delete(keys), undefined);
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
    connection: CacheBase | undefined,
    id: string,
    load?: () => Promise<T | undefined>,
  ): Promise<T | undefined> {
    const running = this._flights.get(id);
    if (running !== undefined) {
      return running;
    }
    const revision = Date.now();
    const forgets = this._forgets;
    const flights = this._flights;
    // Set right after the load starts; read only after it ended.
    const self: { loading?: Promise<T | undefined> } = {};
    const loading: Promise<T | undefined> = (async (): Promise<T | undefined> => {
      const value = await (load === undefined ? this._options.load(id) : load());
      // A `forget` during the load dropped this flight: the value may be old, the local layer
      // does not keep it (the cache keeps it only if no forget retired the key).
      if (flights.get(id) === self.loading && this._isUnforgotten(forgets)) {
        this._keepLocal(id, value);
      }
      if (connection !== undefined) {
        await this._keep(connection, [[id, value]], revision);
      }
      return value;
    })().finally(() => {
      // `forget` may have dropped this flight and a newer one may run.
      if (flights.get(id) === loading) {
        flights.delete(id);
      }
    });
    self.loading = loading;
    flights.set(id, loading);
    return loading;
  }

  /** Loads ids together; each is in flight meanwhile, so a single read of one waits for it. */
  private async _loadBatch(
    connection: CacheBase | undefined,
    ids: readonly string[],
    loadMany: (ids: readonly string[]) => Promise<ReadonlyMap<string, T>>,
  ): Promise<ReadonlyMap<string, T>> {
    const revision = Date.now();
    const forgets = this._forgets;
    const scope = this._flights;
    // The flight of each id of this batch, filled right after the load starts.
    const flights = new Map<string, Promise<T | undefined>>();
    const batch = (async (): Promise<ReadonlyMap<string, T>> => {
      const found = await loadMany(ids);
      for (const id of ids) {
        // Only the ids no `forget` dropped meanwhile (their flight is still this batch's).
        if (flights.get(id) === scope.get(id) && this._isUnforgotten(forgets)) {
          this._keepLocal(id, found.get(id));
        }
      }
      if (connection !== undefined) {
        await this._keep(
          connection,
          ids.map((id) => [id, found.get(id)]),
          revision,
        );
      }
      return found;
    })();
    for (const id of ids) {
      const one: Promise<T | undefined> = batch
        .then((found) => found.get(id))
        .finally(() => {
          if (scope.get(id) === one) {
            scope.delete(id);
          }
        });
      // A failing batch rejects its caller; the waiting single reads get the same error.
      one.catch(() => undefined);
      scope.set(id, one);
      flights.set(id, one);
    }
    return batch;
  }

  /**
   * The connection of the links; links need one (`leyyo.cache.aside.links-need-cache` when it is
   * made), so `cache: false` never reaches here.
   */
  private _cacheOfLinks(): CacheBase {
    const name = this._options.cache;
    return cache.get(name === false ? undefined : name);
  }

  /** The connection, or `undefined` for a cache-aside kept only in the process. */
  private _connection(): CacheBase | undefined {
    const name = this._options.cache;
    return name === false ? undefined : cache.get(name);
  }

  /** The entry of the local layer, unless expired; a read moves it to the end (recently read). */
  private _readLocal(id: string): LocalEntry<T> | undefined {
    const entry = this._local.get(id);
    if (entry === undefined) {
      return undefined;
    }
    this._local.delete(id);
    if (entry.expiresAt <= Date.now()) {
      return undefined;
    }
    this._local.set(id, entry);
    return entry;
  }

  /** Keeps a value or "not found" in the local layer, dropping the least recently read ones. */
  private _keepLocal(id: string, value: T | undefined): void {
    if (this._maxLocal === 0) {
      return;
    }
    const ttl = value === undefined ? this._missingTtl : this._ttl;
    this._local.delete(id);
    this._local.set(id, { value, expiresAt: Date.now() + ttl * 1000 });
    for (const oldest of this._local.keys()) {
      if (this._local.size <= this._maxLocal) {
        break;
      }
      this._local.delete(oldest);
    }
  }

  /** The loads running by id in the scope of the read (`flightScope`). */
  private get _flights(): Map<string, Promise<T | undefined>> {
    return this._scope().values;
  }

  /** The loads by a secondary key running in the scope of the read, by link and key. */
  private get _linkFlights(): Map<string, Promise<T | undefined>> {
    return this._scope().links;
  }

  /** The loads of the process, or of the active call with `flightScope: 'request'`. */
  private _scope(): Flights<T> {
    if (this._options.flightScope !== 'request' || !asl.isActive) {
      return this._processFlights;
    }
    let all = asl.find(REQUEST_FLIGHTS);
    if (all === undefined) {
      all = new Map();
      // The map itself is copied into the forks of the call, so they share its loads.
      asl.set(REQUEST_FLIGHTS, all);
    }
    let own = all.get(this) as Flights<T> | undefined;
    if (own === undefined) {
      own = { values: new Map(), links: new Map() };
      all.set(this, own);
    }
    return own;
  }

  /** Whether no `forget` came since `forgets` was read, where a `forget` cannot drop the loads. */
  private _isUnforgotten(forgets: number): boolean {
    return this._options.flightScope !== 'request' || this._forgets === forgets;
  }

  /**
   * Drops ids from the local layer and from the loads running, so the next read loads again; the
   * reads of the cache server running for them are overtaken.
   */
  private _forgetLocal(ids: readonly string[]): void {
    this._forgets++;
    for (const id of ids) {
      this._local.delete(id);
      this._flights.delete(id);
      for (const reading of this._cacheReads.get(id) ?? []) {
        reading.isOvertaken = true;
      }
    }
  }

  /** Registers a read of the cache server for each id; none without a local layer. */
  private _startCacheReads(ids: readonly string[]): (CacheRead | undefined)[] {
    if (this._maxLocal === 0) {
      return ids.map(() => undefined);
    }
    return ids.map((id) => {
      const reading: CacheRead = { isOvertaken: false };
      const running = this._cacheReads.get(id);
      if (running === undefined) {
        this._cacheReads.set(id, new Set([reading]));
      } else {
        running.add(reading);
      }
      return reading;
    });
  }

  /** Removes the reads of `_startCacheReads` once the cache answered. */
  private _endCacheReads(
    ids: readonly string[],
    readings: readonly (CacheRead | undefined)[],
  ): void {
    ids.forEach((id, index) => {
      const reading = readings[index];
      const running = this._cacheReads.get(id);
      if (reading === undefined || running === undefined) {
        return;
      }
      running.delete(reading);
      if (running.size === 0) {
        this._cacheReads.delete(id);
      }
    });
  }

  /**
   * Tells the other pods of a `forget` (`broadcast`); a publish that fails is logged, and their
   * local entries end with their TTL.
   */
  private async _announce(ids: readonly string[]): Promise<void> {
    const broadcast = this._options.broadcast;
    if (broadcast === undefined) {
      return;
    }
    try {
      await broadcast.publish(broadcast.topic, { name: this.name, ids: [...ids] });
    } catch (e) {
      log.warn(
        'a forget could not reach the other pods; their entries end with their TTL',
        BaseError.cast(e),
        {
          name: this.name,
          topic: broadcast.topic,
          ids: ids.length,
        },
      );
    }
  }

  /**
   * Checks `cache`, `local`, `broadcast` and `links` together; answers the size of the local layer
   * (0 without one).
   * @throws {DeveloperError} `leyyo.cache.aside.invalid-local`, `leyyo.cache.aside.no-store`,
   * `leyyo.cache.aside.links-need-cache`, `leyyo.cache.aside.broadcast-without-local`.
   */
  private _checkLayers(options: CacheAsideOptions<T>): number {
    const max = options.local?.maxEntries;
    if (max !== undefined && (!Number.isSafeInteger(max) || max < 1)) {
      throw new DeveloperError(
        'leyyo.cache.aside.invalid-local',
        'The local layer keeps a whole number of entries, 1 or more',
        {
          name: options.name,
          value: max,
          hint: 'The local layer is bounded by count, so a process never holds more than maxEntries ids of a cache-aside.',
          fix: `Give maxEntries as a whole number: new CacheAside({ name: '${options.name}', load, local: { maxEntries: 10000 } }).`,
        },
      );
    }
    if (options.cache === false && max === undefined) {
      throw new DeveloperError(
        'leyyo.cache.aside.no-store',
        'A cache-aside without a cache needs its local layer',
        {
          name: options.name,
          hint: 'cache: false keeps values only in the process; without local nothing is kept and every read loads.',
          fix: `Add the local layer: new CacheAside({ name: '${options.name}', load, cache: false, local: { maxEntries: 10000 } }).`,
        },
      );
    }
    if (options.cache === false && options.links !== undefined) {
      throw new DeveloperError(
        'leyyo.cache.aside.links-need-cache',
        'Links need a cache connection',
        {
          name: options.name,
          hint: 'A link, its reference and its entries of "not found" live in the cache; the local layer keeps values by id only.',
          fix: `Give the cache-aside a connection (leave cache out for main), or read by id: new CacheAside({ name: '${options.name}', load, local: { maxEntries: 10000 } }).`,
        },
      );
    }
    if (options.broadcast !== undefined && max === undefined) {
      throw new DeveloperError(
        'leyyo.cache.aside.broadcast-without-local',
        'Only a local layer needs its forgets on every pod',
        {
          name: options.name,
          topic: options.broadcast.topic,
          hint: 'A cache server is shared by every pod, so forget clears it once; only the copies in the processes need the broadcast.',
          fix: `Add the local layer: new CacheAside({ name: '${options.name}', load, local: { maxEntries: 10000 }, broadcast }), or leave broadcast out.`,
        },
      );
    }
    return max ?? 0;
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
