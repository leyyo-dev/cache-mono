import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/cache-ioredis', () => import('@leyyo/cache-ioredis'));
