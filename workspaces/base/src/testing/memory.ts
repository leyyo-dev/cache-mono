import { CacheBase, CacheSetup, type CacheOptions, type CacheSettings } from '@leyyo/cache';

interface Entry {
  readonly value: string | Set<string>;
  readonly expiresAt: number;
}

/** The options of a memory cache: only the prefix. */
export type CacheMemoryOptions = CacheOptions;

/** What `CacheMemory` keeps: values, sets and remembered revisions. */
export interface MemoryStore {
  readonly entries: Map<string, Entry>;
  readonly revisions: Map<string, { readonly revision: number; readonly expiresAt: number }>;
}

/**
 * A cache in the process's memory, for tests of code that uses a cache:
 * `CacheMemory.create().configure({}).attach()`. Behaves like the Redis driver, TTLs included. It
 * has no config: `.configure(...)` takes only options.
 */
export class CacheMemory extends CacheBase<MemoryStore> {
  /** Opens at start unless `eager: false` (or `CACHE_EAGER`) says otherwise. */
  static override defaultEager = true;

  private readonly _store: MemoryStore = { entries: new Map(), revisions: new Map() };
  private _isConnected = false;

  /** The setup of a memory cache. */
  static create(name?: string): CacheSetup<CacheMemory, CacheMemoryOptions> {
    return new CacheSetup<CacheMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new CacheMemory(n, settings),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, CacheMemoryOptions>,
  ) {
    super('memory', name, settings);
  }

  /**
   *
   */
  get native(): MemoryStore {
    return this._store;
  }

  /**
   *
   */
  get isConnected(): boolean {
    return this._isConnected;
  }

  /** Opens the connection. */
  protected open(): Promise<void> {
    this._isConnected = true;
    return Promise.resolve();
  }

  /** Closes the connection. */
  protected shut(): Promise<void> {
    this._isConnected = false;
    return Promise.resolve();
  }

  protected sendPing(): Promise<void> {
    return Promise.resolve();
  }

  protected readOne(key: string): Promise<string | undefined> {
    const value = this._live(key)?.value;
    return Promise.resolve(typeof value === 'string' ? value : undefined);
  }

  protected async readMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    return Promise.all(keys.map((k) => this.readOne(k)));
  }

  protected writeMany(
    entries: readonly (readonly [string, string])[],
    ttlSeconds: number,
  ): Promise<void> {
    for (const [key, value] of entries) {
      this._store.entries.set(key, { value, expiresAt: this._expiry(ttlSeconds) });
    }
    return Promise.resolve();
  }

  protected writeIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this._live(key) !== undefined || this._revision(key) !== undefined) {
      return Promise.resolve(false);
    }
    this._store.entries.set(key, { value, expiresAt: this._expiry(ttlSeconds) });
    return Promise.resolve(true);
  }

  protected writeIfNewer(
    key: string,
    value: string,
    revision: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const current = this._revision(key);
    if (current !== undefined && current > revision) {
      return Promise.resolve(false);
    }
    const expiresAt = this._expiry(ttlSeconds);
    this._store.entries.set(key, { value, expiresAt });
    this._store.revisions.set(key, { revision, expiresAt });
    return Promise.resolve(true);
  }

  protected writeRetired(key: string, revision: number, ttlSeconds: number): Promise<void> {
    this._store.entries.delete(key);
    const current = this._revision(key) ?? revision;
    this._store.revisions.set(key, {
      revision: Math.max(current, revision),
      expiresAt: this._expiry(ttlSeconds),
    });
    return Promise.resolve();
  }

  protected remove(keys: readonly string[]): Promise<number> {
    let count = 0;
    for (const key of keys) {
      if (this._live(key) !== undefined) {
        count++;
      }
      this._store.entries.delete(key);
      this._store.revisions.delete(key);
    }
    return Promise.resolve(count);
  }

  protected removeIfEqual(key: string, value: string): Promise<boolean> {
    if (this._live(key)?.value !== value) {
      return Promise.resolve(false);
    }
    this._store.entries.delete(key);
    this._store.revisions.delete(key);
    return Promise.resolve(true);
  }

  protected override readonly hasScan = true;

  /** The pattern of `deleteByPrefix` is an escaped prefix and `*`; keys starting with it go. */
  protected override removeMatching(pattern: string): Promise<number> {
    const prefix = pattern.slice(0, -1).replace(/\\(.)/g, '$1');
    const keys = [...this._store.entries.keys(), ...this._store.revisions.keys()].filter((k) =>
      k.startsWith(prefix),
    );
    return this.remove([...new Set(keys)]);
  }

  protected addMembers(key: string, members: readonly string[], ttlSeconds: number): Promise<void> {
    const current = this._live(key)?.value;
    const set = current instanceof Set ? current : new Set<string>();
    for (const member of members) {
      set.add(member);
    }
    this._store.entries.set(key, { value: set, expiresAt: this._expiry(ttlSeconds) });
    return Promise.resolve();
  }

  protected readMembers(key: string): Promise<string[]> {
    const value = this._live(key)?.value;
    return Promise.resolve(value instanceof Set ? [...value] : []);
  }

  private _expiry(ttlSeconds: number): number {
    return Date.now() + ttlSeconds * 1000;
  }

  private _live(key: string): Entry | undefined {
    const entry = this._store.entries.get(key);
    if (entry !== undefined && entry.expiresAt <= Date.now()) {
      this._store.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private _revision(key: string): number | undefined {
    const found = this._store.revisions.get(key);
    if (found !== undefined && found.expiresAt <= Date.now()) {
      this._store.revisions.delete(key);
      return undefined;
    }
    return found?.revision;
  }
}
