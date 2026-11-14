import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/cache-redis', () => import('@leyyo/cache-redis'));
