import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, systemInfo } from '@leyyo/core';
import { cache, CacheHost } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';

/** The key of a developer error, or `undefined` for anything else. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

afterEach(() => {
  cache.$testReset();
});

describe('[3.1] pool', () => {
  it('[3.1.1] finds an attached connection by its name, `default` without one', () => {
    const main = MemoryCache.create('main').attach();
    const unnamed = MemoryCache.create().attach();
    expect(cache.get('main')).toBe(main);
    expect(cache.get()).toBe(unnamed);
    expect(cache.find('other')).toBeUndefined();
    expect(cache.list()).toEqual([main, unnamed]);
  });

  it('[3.1.2] get throws for a missing name', () => {
    expect(codeOf(() => cache.get('other'))).toBe('leyyo.cache.not-found');
  });

  it('[3.1.3] refuses a second connection of the same name', () => {
    MemoryCache.create('main').attach();
    expect(codeOf(() => MemoryCache.create('main').attach())).toBe('leyyo.cache.duplicate-name');
  });
});

describe('[3.2] setup', () => {
  it('[3.2.1] each setup method is called once and a setup is attached once', () => {
    const setup = MemoryCache.create('a').cache({ prefix: 'x' });
    expect(codeOf(() => setup.cache({ prefix: 'y' }))).toBe('leyyo.cache.repeated-option');
    setup.attach();
    expect(codeOf(() => setup.attach())).toBe('leyyo.cache.attached');
  });

  it('[3.2.2] checks the name and the prefix', () => {
    expect(codeOf(() => MemoryCache.create('Main').attach())).toBe('leyyo.cache.invalid-name');
    expect(codeOf(() => MemoryCache.create('b').cache({ prefix: 'x:' }).attach())).toBe(
      'leyyo.cache.invalid-prefix',
    );
  });

  it('[3.2.3] the prefix is the service name by default', () => {
    expect(MemoryCache.create('c').attach().prefix).toBe(systemInfo.serviceName);
  });
});

describe('[3.3] host', () => {
  it('[3.3.1] opens every connection at bootstrap and closes them at shutdown', async () => {
    const one = MemoryCache.create('one').attach();
    const two = MemoryCache.create('two').attach();
    const host = new CacheHost();
    await host.connect();
    expect([one.isConnected, two.isConnected]).toEqual([true, true]);
    await host.close();
    expect([one.isConnected, two.isConnected]).toEqual([false, false]);
  });

  it('[3.3.2] a setup never attached stops the bootstrap', async () => {
    MemoryCache.create('lost');
    await expect(new CacheHost().connect()).rejects.toThrow(DeveloperError);
  });
});
