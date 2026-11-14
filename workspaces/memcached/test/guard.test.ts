import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/cache-memcached', () => import('@leyyo/cache-memcached'));
