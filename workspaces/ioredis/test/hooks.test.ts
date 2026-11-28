import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sourceHookTool } from '@leyyo/core';
import { cache, type CacheSettings, type SourceOpened } from '@leyyo/cache';
import {
  CacheIoredis,
  CacheIoredisConfig,
  CacheIoredisSetup,
  type CacheIoredisOptions,
} from '@leyyo/cache-ioredis';

/** CacheIoredis without a server: `open` and `shut` do nothing. */
class OfflineIoredis extends CacheIoredis {
  static override create(name?: string): CacheIoredisSetup {
    return new CacheIoredisSetup(
      name,
      (settings, n, library) => new OfflineIoredis(n, settings, library),
      CacheIoredisConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheIoredisOptions, CacheIoredisOptions>,
    library: object | undefined,
  ) {
    super(name, settings, library);
  }

  protected override open(): Promise<void> {
    return Promise.resolve();
  }

  protected override shut(): Promise<void> {
    return Promise.resolve();
  }
}

const KEY = { id: 'k1', secret: 'cache-hook-key' };
const URL = 'redis://leyyo:Foobar123!!@127.0.0.1:36379';

afterEach(() => {
  cache.$testReset();
});

describe('hooks', () => {
  test('[cache-t85] the URL of the config, a secret, arrives as a digest, never in clear', async () => {
    const got: SourceOpened[] = [];
    cache.hook({ opened: (e) => void got.push(e) }, { digestKey: KEY });
    const item = OfflineIoredis.create().configure({ url: URL, prefix: 'app' }).attach();
    await item.connect();
    await testTool.settle();
    testMatch.like(got[0], {
      area: 'cache',
      tech: 'ioredis',
      name: 'main',
      given: 'options',
      hasNative: false,
      fields: { prefix: 'app' },
    });
    testMatch.same(got[0]?.fields['url'], sourceHookTool.digest(URL, KEY));
    assert.ok(!JSON.stringify(got[0]).includes('Foobar123'));
    await item.close();
  });
});
