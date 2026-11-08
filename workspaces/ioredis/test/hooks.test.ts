import { afterEach, describe, expect, it } from 'vitest';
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

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const KEY = { id: 'k1', secret: 'cache-hook-key' };
const URL = 'redis://yelmer:Fener77!!@localhost:6379';

afterEach(() => {
  cache.$testReset();
});

describe('[4.1] hooks', () => {
  it('[4.1.1] the URL of the config, a secret, arrives as a digest, never in clear', async () => {
    const got: SourceOpened[] = [];
    cache.hook({ opened: (e) => void got.push(e) }, { digestKey: KEY });
    const item = OfflineIoredis.create().configure({ url: URL, prefix: 'app' }).attach();
    await item.connect();
    await settle();
    expect(got[0]).toMatchObject({
      area: 'cache',
      tech: 'ioredis',
      name: 'main',
      given: 'options',
      hasNative: false,
      fields: { prefix: 'app' },
    });
    expect(got[0]?.fields['url']).toEqual(sourceHookTool.digest(URL, KEY));
    expect(JSON.stringify(got[0])).not.toContain('Fener77');
    await item.close();
  });
});
