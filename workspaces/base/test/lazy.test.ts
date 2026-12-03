import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, ConfigLoadError, config, connections, Field, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  CacheHost,
  CacheSetup,
  CacheUnavailableError,
  cache,
  type CacheOptions,
  type CacheSettings,
} from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';
import { FlakyMemory } from './flaky.ts';

afterEach(async () => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

/** A memory cache that counts its opens, like a driver that connects to a server. */
class CountingMemory extends FlakyMemory {
  opens = 0;

  static counting(name?: string): CacheSetup<CountingMemory, CacheMemoryOptions> {
    return new CacheSetup<CountingMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new CountingMemory(n, settings),
      undefined,
    );
  }

  protected override async open(): Promise<void> {
    this.opens += 1;
    // A connect takes a moment, so concurrent first commands meet while it is in flight.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await super.open();
  }
}

@Config('cache.test.LazyMemoryConfig', { prefix: 'CACHE_LAZY_MEMORY', onDemand: true })
class LazyMemoryConfig implements CacheOptions {
  @Field('leyyo.core.PlainText')
  prefix!: string;
  @Field('boolean | undefined')
  eager: boolean | undefined;
}

/** A memory cache that reads `CACHE_LAZY_MEMORY_*`, like a driver with a config class. */
class LazyMemory extends CacheMemory {
  static override defaultEager = false;

  static lazy(name?: string): CacheSetup<LazyMemory, CacheMemoryOptions, LazyMemoryConfig> {
    return new CacheSetup<LazyMemory, CacheMemoryOptions, LazyMemoryConfig>(
      name,
      (settings, n) => new LazyMemory(n, settings),
      LazyMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, LazyMemoryConfig>,
  ) {
    super(name, settings);
  }
}

describe('a cache connection opened on its first command', () => {
  test('[cache-t154] a connection that is not eager stays idle at start; its first commands share one open', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const orders = CountingMemory.counting('orders').configure({ eager: false }).attach();
    assert.equal(orders.direction, 'outbound');
    const host = new CacheHost();
    await host.connect();
    const connection = connections.find('cache', 'orders');
    assert.equal(connection?.direction, 'outbound');
    assert.equal(connection.isEager, false);
    assert.equal(connection.isIdle, true);
    assert.equal(orders.isConnected, false);
    assert.equal(orders.opens, 0);
    // The health check takes the registered connection, which readiness counts healthy while idle.
    assert.equal(infra.checks.get('cache-orders')?.connection, connection);
    await Promise.all([orders.set('a', '1', 60), orders.get('a'), orders.get('b')]);
    assert.equal(orders.opens, 1);
    assert.equal(orders.isConnected, true);
    assert.equal(connection.isIdle, false);
    assert.equal(await orders.get('a'), '1');
    assert.equal(orders.opens, 1);
    await host.close();
  });

  test('[cache-t155] the memory cache opens at start by default; CACHE_EAGER wins over the eager of a connection', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = CacheMemory.create('memory').configure({}).attach();
    const held = CacheMemory.create('held').configure({ eager: false }).attach();
    assert.equal(memory.$leyyo.isEager(), true);
    assert.equal(held.$leyyo.isEager(), false);
    const host = new CacheHost();
    await host.connect();
    assert.equal(memory.isConnected, true);
    assert.equal(held.isConnected, false);
    await host.close();
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    config.load({ sources: [testTool.source({ CACHE_EAGER: 'false' })] });
    const off = CacheMemory.create('memory').configure({}).attach();
    const forced = CacheMemory.create('forced').configure({ eager: true }).attach();
    assert.equal(off.$leyyo.isEager(), false);
    assert.equal(forced.$leyyo.isEager(), false);
    const again = new CacheHost();
    await again.connect();
    assert.equal(off.isConnected, false);
    assert.equal(forced.isConnected, false);
    await again.close();
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    config.load({ sources: [testTool.source({ CACHE_EAGER: 'true' })] });
    const on = CacheMemory.create('on').configure({ eager: false }).attach();
    const third = new CacheHost();
    await third.connect();
    assert.equal(on.isConnected, true);
    await third.close();
  });

  test('[cache-t156] the config of a connection is read and checked at start, opened or not; its _EAGER key opens it', async () => {
    LazyMemory.lazy().configure(LazyMemoryConfig).attach();
    config.load({ sources: [testTool.source()] });
    await assert.rejects(new CacheHost().connect(), ConfigLoadError);
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    const idle = LazyMemory.lazy().configure(LazyMemoryConfig).attach();
    config.load({ sources: [testTool.source({ CACHE_LAZY_MEMORY_PREFIX: 'orders' })] });
    const host = new CacheHost();
    await host.connect();
    assert.equal(idle.isConnected, false);
    assert.equal(idle.prefix, 'orders');
    await host.close();
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    const eager = LazyMemory.lazy().configure(LazyMemoryConfig).attach();
    config.load({
      sources: [
        testTool.source({ CACHE_LAZY_MEMORY_PREFIX: 'orders', CACHE_LAZY_MEMORY_EAGER: 'true' }),
      ],
    });
    const again = new CacheHost();
    await again.connect();
    assert.equal(eager.isConnected, true);
    await again.close();
  });

  test('[cache-t157] a first open that fails fails the command with CacheUnavailableError; a required connection tries again on its next command', async () => {
    config.load({ sources: [testTool.source()] });
    const orders = CountingMemory.counting('orders').configure({ eager: false }).attach();
    const host = new CacheHost();
    await host.connect();
    orders.failOpen = true;
    await assert.rejects(orders.get('a'), CacheUnavailableError);
    assert.equal(orders.isConnected, false);
    orders.failOpen = false;
    assert.equal(await orders.get('a'), undefined);
    assert.equal(orders.isConnected, true);
    assert.equal(orders.opens, 2);
    await host.close();
    // Closed at shutdown: a later command never opens it again.
    await assert.rejects(orders.get('a'), CacheUnavailableError);
    assert.equal(orders.opens, 2);
  });
});
