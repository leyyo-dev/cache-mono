// A memory cache for tests of code that uses a cache, and the shared tests of cache drivers
// (the suite needs Vitest).
export { CacheMemory, type CacheMemoryOptions, type MemoryStore } from './memory.ts';
export { cacheSuite, type CacheSuiteFactory } from './suite.ts';
