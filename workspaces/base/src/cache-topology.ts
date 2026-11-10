import { defineLiteral } from '@leyyo/core';

// samet-define:literal
const ITEMS = ['standalone', 'cluster', 'proxy'] as const;
/**
 * How the servers of a cache stand: one server (or a primary with Sentinel), a Redis Cluster, or
 * servers behind a proxy that shares the keys among them (Twemproxy). Set in the setup:
 * `.cluster()`, `.proxy()`; `standalone` by default.
 */
export type CacheTopology = (typeof ITEMS)[number];
/** Every topology of a cache. */
export const CacheTopologyItems: readonly [CacheTopology, ...CacheTopology[]] = ITEMS;

defineLiteral([...CacheTopologyItems], 'leyyo.cache.CacheTopology');
