import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, systemInfo } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache, CacheHost, CacheSetup } from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';

afterEach(() => {
  cache.$testReset();
});

describe('setup', () => {
  test('[cache-t72] each setup method is called once and a setup is attached once', () => {
    const setup = CacheMemory.create('a').configure({ prefix: 'x' });
    assert.equal(
      testTool.codeOf(() => setup.configure({ prefix: 'y' })),
      'leyyo.core.setup.repeated-option',
    );
    setup.attach();
    assert.equal(
      testTool.codeOf(() => setup.attach()),
      'leyyo.core.setup.attached',
    );
  });

  test('[cache-t73] checks the prefix', () => {
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('b').configure({ prefix: 'x:' }).attach()),
      'leyyo.cache.invalid-prefix',
    );
  });

  test('[cache-t243] a connection another area builds for itself is not built again by the pool when that build failed', () => {
    const setup = CacheMemory.create('own').configure({ prefix: 'x:' });
    assert.equal(
      testTool.codeOf(() => setup.$leyyo.build()),
      'leyyo.cache.invalid-prefix',
    );
    assert.deepEqual(cache.list(), []);
  });

  test('[cache-t74] the prefix is the service name by default', () => {
    assert.equal(CacheMemory.create('c').configure({}).attach().prefix, systemInfo.serviceName);
  });
});

describe('configure', () => {
  test('[cache-t75] is required; the memory cache has no config and takes only options', () => {
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('a').attach()),
      'leyyo.cache.missing-options',
    );
    cache.$testReset();
    assert.equal(
      testTool.codeOf(() => CacheMemory.create('b').configure('some.Config').attach()),
      'leyyo.core.config.no-config',
    );
  });
});

/** A memory cache whose open waits for `openGate` and counts the opens, and whose close may fail. */
class GatedMemory extends CacheMemory {
  openGate: Promise<void> | undefined;
  opens = 0;
  failClose: Error | undefined;

  static gated(name?: string): CacheSetup<GatedMemory, CacheMemoryOptions> {
    return new CacheSetup<GatedMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new GatedMemory(n, settings),
      undefined,
    );
  }

  protected override async open(): Promise<void> {
    this.opens += 1;
    await this.openGate;
    await super.open();
  }

  protected override shut(): Promise<void> {
    return this.failClose === undefined ? super.shut() : Promise.reject(this.failClose);
  }
}

describe('connect and close', () => {
  test('[cache-t76] a second connect shares the open in flight; close waits for it and closes it', async () => {
    const memory = GatedMemory.gated('slow').configure({}).attach();
    let release: () => void = () => undefined;
    memory.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const connecting = memory.connect();
    const second = memory.connect();
    const closing = memory.close();
    release();
    await Promise.all([connecting, second, closing]);
    assert.equal(memory.opens, 1);
    assert.equal(memory.isConnected, false);
  });

  test('[cache-t77] a connection that fails to close is logged as a warning with its name', async () => {
    const broken = GatedMemory.gated('broken').configure({}).attach();
    const other = GatedMemory.gated('other').configure({}).attach();
    await broken.connect();
    await other.connect();
    broken.failClose = new RangeError('disk full');
    const lines = logger.$testCapture();
    try {
      await new CacheHost().close();
    } finally {
      logger.$testReset();
    }
    assert.equal(other.isConnected, false);
    const warned = lines.filter((l) => l.level === 'warn');
    assert.equal(warned.length, 1);
    testMatch.like(warned[0], {
      message: 'a cache connection failed to close',
      fields: { cache: 'broken' },
    });
  });
});
