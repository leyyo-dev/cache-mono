// A memory cache for tests of code that uses a cache; the shared tests of cache drivers (they need
// Vitest) are in `@leyyo/cache/testing/suite`.
export { CacheMemory, type CacheMemoryOptions, type MemoryStore } from './memory.ts';
