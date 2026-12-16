import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/cache-upstash', () => import('@leyyo/cache-upstash'));
