import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { cache } from '@leyyo/cache';
import * as driver from '@leyyo/cache-ioredis';
import { CacheIoredis } from '@leyyo/cache-ioredis';

/** Whether ioredis was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// ioredis as it is, telling when it is loaded.
vi.mock('ioredis', async (importOriginal) => {
  library.isLoaded = true;
  return importOriginal();
});

afterEach(() => {
  cache.$testReset();
});

describe('ioredis loaded when the connection opens', () => {
  test('[cache-t177] ioredis loads only when the connection opens, and the main entry re-exports nothing of it', async () => {
    const names = Object.keys(driver);
    for (const name of ['Redis', 'Cluster', 'ReplyError']) {
      assert.equal(names.includes(name), false, name);
    }
    const redis = CacheIoredis.create('lazy')
      .configure({ url: 'redis://127.0.0.1:1', prefix: 't' })
      .native({ retryStrategy: () => null })
      .attach();
    assert.equal(library.isLoaded, false);
    await assert.rejects(redis.connect());
    assert.equal(library.isLoaded, true);
  });
});
