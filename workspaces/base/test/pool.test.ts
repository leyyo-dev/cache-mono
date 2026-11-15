import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { systemInfo } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  cache.$testReset();
});

describe('[3.2] setup', () => {
  test('[3.2.1] each setup method is called once and a setup is attached once', () => {
    const setup = CacheMemory.create('a').configure({ prefix: 'x' });
    assert.equal(
      testTool.codeOf(() => setup.configure({ prefix: 'y' })),
      'leyyo.cache.repeated-option',
    );
    setup.attach();
    assert.equal(
      testTool.codeOf(() => setup.attach()),
      'leyyo.cache.attached',
    );
  });

  test('[3.2.2] checks the prefix', () => {
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('b').configure({ prefix: 'x:' }).attach()),
      'leyyo.cache.invalid-prefix',
    );
  });

  test('[3.2.3] the prefix is the service name by default', () => {
    assert.equal(CacheMemory.create('c').configure({}).attach().prefix, systemInfo.serviceName);
  });
});

describe('[3.4] configure', () => {
  test('[3.4.1] is required; the memory cache has no config and takes only options', () => {
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('a').attach()),
      'leyyo.cache.missing-options',
    );
    cache.$testReset();
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('b').configure('some.Config').attach()),
      'leyyo.cache.no-config',
    );
  });
});
