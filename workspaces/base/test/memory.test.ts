import { CacheMemory } from '@leyyo/cache/testing';
import { cacheSuite } from '@leyyo/cache/testing/suite';

cacheSuite(2, (prefix) => CacheMemory.create(prefix).configure({ prefix }).attach());
