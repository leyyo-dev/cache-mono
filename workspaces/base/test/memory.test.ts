import { cacheSuite, MemoryCache } from '@leyyo/cache/testing';

cacheSuite(2, (prefix) => MemoryCache.create(prefix).cache({ prefix }).attach());
