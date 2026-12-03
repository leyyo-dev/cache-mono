import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { cache } from '@leyyo/cache';
import * as driver from '@leyyo/cache-memcached';
import { CacheMemcached } from '@leyyo/cache-memcached';

/** Whether memcache-client was loaded. */
const library = vi.hoisted(() => ({ isLoaded: false }));

// memcache-client as it is, telling when it is loaded.
vi.mock('memcache-client', async (importOriginal) => {
  library.isLoaded = true;
  return importOriginal();
});

afterEach(() => {
  cache.$testReset();
});

describe('memcache-client loaded when the connection opens', () => {
  test('[cache-t178] memcache-client loads only when the connection opens, and the main entry re-exports nothing of it', async () => {
    assert.equal(Object.keys(driver).includes('MemcacheClient'), false);
    const mc = CacheMemcached.create('lazy')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .native({ connectTimeout: 500, cmdTimeout: 500 })
      .attach();
    assert.equal(library.isLoaded, false);
    await assert.rejects(mc.connect());
    assert.equal(library.isLoaded, true);
  });
});
