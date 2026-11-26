// The shared tests (they need Vitest); `@leyyo/cache/testing` loads without it, so a script or
// an example can take its memory drivers and helpers next to those of other packages.
export { cacheSuite, type CacheSuiteFactory } from './suite.ts';
