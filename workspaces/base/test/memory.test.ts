import { cacheSuite, CacheMemory } from '@leyyo/cache/testing';

cacheSuite(2, (prefix) => CacheMemory.create(prefix).configure({ prefix }).attach());
