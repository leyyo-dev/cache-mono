import { HookSet, type SourceHook } from '@leyyo/core';

/**
 * The hook of the cache connections (`docs/hooks.md` of leyyo/common-mono): told when a connection
 * opens (`opened`) and closes (`closed`). Attached with `cache.hook(...)`.
 */
export type CacheHook = SourceHook;

/** The hooks attached with `cache.hook(...)`; the base sends them its events. Not exported. */
export const cacheHooks = new HookSet<CacheHook>('cache', '@leyyo/cache');
