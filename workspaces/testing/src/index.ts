// The shared tests of the cache packages. They need Vitest, so they live in this test-only
// package (a dev dependency); the fakes that need no Vitest stay in `@leyyo/cache/testing`.
import './leyyo/guard.ts';

export { cacheSuite, type CacheSuiteFactory } from './suite.ts';
export { cacheDownSuite, type CacheDownSuiteFactory } from './down-suite.ts';
