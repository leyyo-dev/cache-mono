import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, systemInfo } from '@leyyo/core';
import { cache, CacheHost } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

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
  it('[3.1.1] finds an attached connection by its name, `main` without one', () => {
    const main = CacheMemory.create().configure({}).attach();
    const sessions = CacheMemory.create('sessions').configure({}).attach();
    expect(main.name).toBe('main');
    expect(cache.get('main')).toBe(main);
    expect(cache.get()).toBe(main);
    expect(cache.find('other')).toBeUndefined();
    expect(cache.list()).toEqual([main, sessions]);
  });

  it('[3.1.2] get throws for a missing name', () => {
    expect(codeOf(() => cache.get('other'))).toBe('leyyo.cache.not-found');
  });

  it('[3.1.3] refuses a second connection of the same name', () => {
    CacheMemory.create('main').configure({}).attach();
    expect(codeOf(() => CacheMemory.create('main').configure({}).attach())).toBe(
      'leyyo.cache.duplicate-name',
    );
  });
});

describe('[3.2] setup', () => {
  it('[3.2.1] each setup method is called once and a setup is attached once', () => {
    const setup = CacheMemory.create('a').configure({ prefix: 'x' });
    expect(codeOf(() => setup.configure({ prefix: 'y' }))).toBe('leyyo.cache.repeated-option');
    setup.attach();
    expect(codeOf(() => setup.attach())).toBe('leyyo.cache.attached');
  });

  it('[3.2.2] checks the name and the prefix', () => {
    expect(codeOf(() => CacheMemory.create('Main').configure({}).attach())).toBe(
      'leyyo.cache.invalid-name',
    );
    expect(codeOf(() => CacheMemory.create('b').configure({ prefix: 'x:' }).attach())).toBe(
      'leyyo.cache.invalid-prefix',
    );
  });

  it('[3.2.3] the prefix is the service name by default', () => {
    expect(CacheMemory.create('c').configure({}).attach().prefix).toBe(systemInfo.serviceName);
  });
});

describe('[3.3] host', () => {
  it('[3.3.1] opens every connection at bootstrap and closes them at shutdown', async () => {
    const one = CacheMemory.create('one').configure({}).attach();
    const two = CacheMemory.create('two').configure({}).attach();
    const host = new CacheHost();
    await host.connect();
    expect([one.isConnected, two.isConnected]).toEqual([true, true]);
    await host.close();
    expect([one.isConnected, two.isConnected]).toEqual([false, false]);
  });

  it('[3.3.2] a setup left without attach() and its options stops the bootstrap', async () => {
    CacheMemory.create('lost');
    await expect(new CacheHost().connect()).rejects.toThrow(DeveloperError);
  });
});

describe('[3.4] configure', () => {
  it('[3.4.1] is required; the memory cache has no config and takes only options', () => {
    expect(codeOf(() => CacheMemory.create('a').attach())).toBe('leyyo.cache.missing-options');
    cache.$testReset();
    expect(codeOf(() => CacheMemory.create('b').configure('some.Config').attach())).toBe(
      'leyyo.cache.no-config',
    );
  });
});
