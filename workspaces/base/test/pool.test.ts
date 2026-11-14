import { afterEach, describe, expect, it } from 'vitest';
import { systemInfo } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  cache.$testReset();
});

describe('[3.2] setup', () => {
  it('[3.2.1] each setup method is called once and a setup is attached once', () => {
    const setup = CacheMemory.create('a').configure({ prefix: 'x' });
    expect(testTool.codeOf(() => setup.configure({ prefix: 'y' }))).toBe(
      'leyyo.cache.repeated-option',
    );
    setup.attach();
    expect(testTool.codeOf(() => setup.attach())).toBe('leyyo.cache.attached');
  });

  it('[3.2.2] checks the prefix', () => {
    expect(
      testTool.codeOf(() => CacheMemory.create('b').configure({ prefix: 'x:' }).attach()),
    ).toBe('leyyo.cache.invalid-prefix');
  });

  it('[3.2.3] the prefix is the service name by default', () => {
    expect(CacheMemory.create('c').configure({}).attach().prefix).toBe(systemInfo.serviceName);
  });
});

describe('[3.4] configure', () => {
  it('[3.4.1] is required; the memory cache has no config and takes only options', () => {
    expect(testTool.codeOf(() => CacheMemory.create('a').attach())).toBe(
      'leyyo.cache.missing-options',
    );
    cache.$testReset();
    expect(testTool.codeOf(() => CacheMemory.create('b').configure('some.Config').attach())).toBe(
      'leyyo.cache.no-config',
    );
  });
});
