import { describe } from 'vitest';
import { cacheSuite } from '@leyyo/cache/testing';
import { RedisCache } from '@leyyo/cache-redis';

// Runs against a real server when REDIS_URL is set (e.g. the local docker Redis); skipped otherwise.
const url = process.env['REDIS_URL'];

describe.skipIf(url === undefined)('[2] redis', () => {
  cacheSuite(2, (prefix) =>
    RedisCache.create(prefix)
      .redis({ url: url ?? '' })
      .cache({ prefix })
      .attach(),
  );
});
