import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, connections, Field, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  CacheConnectionScopeItems,
  CacheHost,
  CacheSetup,
  cache,
  type CacheConnectionScope,
  type CacheOptions,
  type CacheSettings,
} from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

afterEach(async () => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

@Config('cache.test.ScopedMemoryConfig', { prefix: 'CACHE_SCOPED_MEMORY', onDemand: true })
class ScopedMemoryConfig implements CacheOptions {
  @Field('leyyo.core.PlainText')
  prefix!: string;
}

/**
 * A memory cache with a config whose options ask for a client per request, as a driver that turns
 * its config's values (`toOptions`) might.
 */
class ScopedMemory extends CacheMemory {
  static scoped(name?: string): CacheSetup<ScopedMemory, CacheMemoryOptions, ScopedMemoryConfig> {
    return new CacheSetup<ScopedMemory, CacheMemoryOptions, ScopedMemoryConfig>(
      name,
      (settings, n) => new ScopedMemory(n, settings),
      ScopedMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, ScopedMemoryConfig>,
  ) {
    super(name, settings);
  }

  protected override toOptions(values: ScopedMemoryConfig): CacheMemoryOptions {
    return { prefix: values.prefix, connectionScope: 'request' };
  }
}

/** A memory cache that opens a client per request, as an edge driver would. */
class EdgeMemory extends CacheMemory {
  static edge(name?: string): CacheSetup<EdgeMemory, CacheMemoryOptions> {
    return new CacheSetup<EdgeMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new EdgeMemory(n, settings),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, CacheMemoryOptions>,
  ) {
    super(name, settings);
  }

  protected override get connectionScopes(): readonly CacheConnectionScope[] {
    return ['process', 'request'];
  }
}

@Config('cache.test.EdgeMemoryConfig', { prefix: 'CACHE_EDGE_MEMORY', onDemand: true })
class EdgeMemoryConfig implements CacheOptions {
  @Field('leyyo.core.PlainText')
  prefix!: string;
  @Field('boolean | undefined')
  eager: boolean | undefined;
}

/** A memory cache per request whose config may ask to open at start (`CACHE_EDGE_MEMORY_EAGER`). */
class EdgeConfigMemory extends CacheMemory {
  static edge(name?: string): CacheSetup<EdgeConfigMemory, CacheMemoryOptions, EdgeMemoryConfig> {
    return new CacheSetup<EdgeConfigMemory, CacheMemoryOptions, EdgeMemoryConfig>(
      name,
      (settings, n) => new EdgeConfigMemory(n, settings),
      EdgeMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, EdgeMemoryConfig>,
  ) {
    super(name, settings);
  }

  protected override get connectionScopes(): readonly CacheConnectionScope[] {
    return ['process', 'request'];
  }

  protected override toOptions(values: EdgeMemoryConfig): CacheMemoryOptions {
    return { prefix: values.prefix, connectionScope: 'request', eager: values.eager };
  }
}

describe('connection scope', () => {
  test('[cache-t160] a connection runs for the process; a driver without request refuses it at attach, or at start from a config; the lazy open stays', async () => {
    config.load({ sources: [testTool.source()] });
    const main = CacheMemory.create('main').configure({ prefix: 'orders' }).attach();
    const given = CacheMemory.create('given')
      .configure({ prefix: 'orders', connectionScope: 'process', eager: false })
      .attach();
    assert.equal(main.connectionScope, 'process');
    assert.equal(given.connectionScope, 'process');
    // The scope does not change when a connection opens (dsr.3.8): read at start, opened on use.
    const host = new CacheHost();
    await host.connect();
    assert.equal(main.isConnected, true);
    assert.equal(given.isConnected, false);
    await given.set('a', '1', 60);
    assert.equal(given.isConnected, true);
    await host.close();
    assert.equal(
      testTool.codeOf(() =>
        CacheMemory.create('edge')
          .configure({ prefix: 'orders', connectionScope: 'request' })
          .attach(),
      ),
      'leyyo.cache.unsupported-scope',
    );

    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    ScopedMemory.scoped().configure(ScopedMemoryConfig).attach();
    config.load({ sources: [testTool.source({ CACHE_SCOPED_MEMORY_PREFIX: 'orders' })] });
    assert.equal(
      await testTool.rejectionCodeOf(new CacheHost().connect()),
      'leyyo.cache.unsupported-scope',
    );
  });

  test('[cache-t161] a driver that runs per request takes the request scope; every scope has a text', async () => {
    config.load({ sources: [testTool.source()] });
    const edge = EdgeMemory.edge('edge')
      .configure({ prefix: 'orders', connectionScope: 'request' })
      .attach();
    assert.equal(edge.connectionScope, 'request');
    const host = new CacheHost();
    await host.connect();
    assert.equal(edge.isConnected, false);
    assert.equal(await edge.get('a'), undefined);
    assert.equal(edge.isConnected, true);
    await host.close();

    // Never eager with the request scope, not even on a driver that is by default: `eager: true`
    // is refused at attach, `CACHE_EAGER` at start.
    assert.equal(
      testTool.codeOf(() =>
        EdgeMemory.edge('eager')
          .configure({ prefix: 'orders', connectionScope: 'request', eager: true })
          .attach(),
      ),
      'leyyo.cache.eager-request',
    );
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    EdgeMemory.edge('edge').configure({ prefix: 'orders', connectionScope: 'request' }).attach();
    config.load({ sources: [testTool.source({ CACHE_EAGER: 'true' }, 'env')] });
    assert.equal(
      await testTool.rejectionCodeOf(new CacheHost().connect()),
      'leyyo.cache.eager-request',
    );

    const texts = (en as Record<string, Record<string, string> | undefined>)[
      'leyyo.cache.CacheConnectionScope'
    ];
    testMatch.same(Object.keys(texts ?? {}).sort(), [...CacheConnectionScopeItems].sort());
  });

  test('[cache-t183] the _EAGER key of a driver config on a connection per request fails the start with eager-request', async () => {
    EdgeConfigMemory.edge().configure(EdgeMemoryConfig).attach();
    config.load({
      sources: [
        testTool.source({ CACHE_EDGE_MEMORY_PREFIX: 'orders', CACHE_EDGE_MEMORY_EAGER: 'true' }),
      ],
    });
    assert.equal(
      await testTool.rejectionCodeOf(new CacheHost().connect()),
      'leyyo.cache.eager-request',
    );
  });
});
