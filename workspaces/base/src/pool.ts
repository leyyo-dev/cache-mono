import { dataSourcePools, DeveloperError, type DataSourcePool } from '@leyyo/core';
import { cacheAttachWatch } from './attach-watch.ts';
import type { CacheBase } from './base.ts';
import { cacheHooks, type CacheHook } from './hooks.ts';

/**
 * The cache connections of the process, by name (the pool of `@leyyo/core`): `get(name?)` throws
 * `leyyo.cache.not-found`; `hook(...)` takes a `CacheHook` or a transport of its events. A read
 * attaches the setups left without `.attach()` first.
 */
export type CachePool = DataSourcePool<CacheBase, CacheHook>;

/** The cache connections of the process: `cache.get('main')`. */
export const cache: CachePool = dataSourcePools.create<CacheBase, CacheHook>({
  hooks: cacheHooks,
  resetKey: 'leyyo.cache.cache',
  // One attached after the host started joins the lifecycle too (record-39).
  onAdd: (connection) => {
    cacheAttachWatch.added(connection);
  },
  errors: {
    notFound: (name) =>
      new DeveloperError('leyyo.cache.not-found', 'No cache connection of this name', {
        name,
        hint: 'cache.get(name) returns only a connection whose setup was created; none has this name.',
        fix: `Set up the connection at startup, e.g. CacheRedis.named('${name}').configure(...) (CacheRedis.configure(...) for main), check the name, or use cache.find(name) when it is optional.`,
      }),
    duplicateName: (connection) =>
      new DeveloperError(
        'leyyo.cache.duplicate-name',
        'A cache connection of this name is already attached',
        {
          name: connection.name,
          hint: 'Connections are found by their names; two with the same name could not be told apart.',
          fix: `Set up "${connection.name}" once, or give the second setup another name: CacheRedis.named('other-name').configure(...).`,
        },
      ),
  },
});
