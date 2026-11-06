import { describe } from 'vitest';
import { cacheSuite } from '@leyyo/cache/testing';
import { IoRedisCache } from '@leyyo/cache-ioredis';

// Runs against a real server when IOREDIS_URL is set (e.g. the local docker Redis); skipped otherwise.
const url = process.env['IOREDIS_URL'];

describe.skipIf(url === undefined)('[2] ioredis', () => {
  cacheSuite(2, (prefix) =>
    IoRedisCache.create(prefix)
      .ioredis({ url: url ?? '' })
      .cache({ prefix })
      .attach(),
  );
});
