import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type BaseError,
  Config,
  config,
  ConfigLoadError,
  connections,
  Field,
  Injectable,
  logger,
  OnBootstrap,
  OnReady,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  cache,
  CacheHost,
  CacheSetup,
  CacheUnavailableError,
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

/** A connection left for its first command, as a driver of a real server. */
const COLD = { eager: false };

@Config('cache.test.LateMemoryConfig', { prefix: 'CACHE_LATE_MEMORY', onDemand: true })
class LateMemoryConfig implements CacheOptions {
  @Field('leyyo.core.PlainText')
  prefix!: string;
}

/** A memory cache that reads `CACHE_LATE_MEMORY_*`, like a driver with a config class. */
class LateMemory extends CacheMemory {
  static late(name?: string): CacheSetup<LateMemory, CacheMemoryOptions, LateMemoryConfig> {
    return new CacheSetup<LateMemory, CacheMemoryOptions, LateMemoryConfig>(
      name,
      (settings, n) => new LateMemory(n, settings),
      LateMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: CacheSettings<CacheMemoryOptions, LateMemoryConfig>,
  ) {
    super(name, settings);
  }
}

/** What the application's hooks of a test do; set by the test before the start. */
const steps: { bootstrap: () => Promise<void> | void; ready: () => Promise<void> | void } = {
  bootstrap: () => undefined,
  ready: () => undefined,
};

/** An application class whose bootstrap hook runs after `CacheHost` opened the connections. */
@Injectable()
class AppSetup {
  @OnBootstrap({ after: [CacheHost] })
  async attach(): Promise<void> {
    await steps.bootstrap();
  }

  @OnReady()
  async use(): Promise<void> {
    await steps.ready();
  }
}

/** An application class whose bootstrap hook says it runs before `CacheHost`. */
@Injectable()
class EarlySetup {
  @OnBootstrap({ before: [CacheHost] })
  attach(): void {
    FlakyMemory.flaky('early').configure(COLD).attach();
  }
}

function load(env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source(env, 'env')] });
}

describe('connections attached inside a bootstrap hook (record-39)', () => {
  test('[cache-t216] a connection attached in a bootstrap hook after the host opens on its first command and has its health check', async () => {
    const infra = testTool.infra();
    load();
    let late: FlakyMemory | undefined;
    steps.bootstrap = () => {
      late = FlakyMemory.flaky('late').configure(COLD).attach();
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.ok(late !== undefined);
      assert.equal(late.isConnected, false);
      assert.equal(connections.find('cache', 'late')?.isIdle, true);
      assert.ok(infra.checks.has('cache-late'));
      await late.set('k', 'v', 60);
      assert.equal(await late.get('k'), 'v');
      assert.equal(late.isConnected, true);
      assert.equal(late.opens, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[cache-t217] an eager connection attached in a bootstrap hook is open before the ready hooks use it, opened once', async () => {
    load();
    let late: FlakyMemory | undefined;
    let wasOpenAtReady: boolean | undefined;
    steps.bootstrap = () => {
      late = FlakyMemory.flaky('late').configure({ eager: true }).attach();
    };
    steps.ready = async () => {
      await late?.set('k', 'v', 60);
      wasOpenAtReady = late?.isConnected;
    };
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.equal(wasOpenAtReady, true);
      assert.equal(late?.opens, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[cache-t218] an eager connection attached in a bootstrap hook that cannot open fails the start with CacheUnavailableError', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => {
      const late = FlakyMemory.flaky('late').configure({ eager: true }).attach();
      late.failOpen = true;
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    const error = (await testTool.rejectionOf(lifecycle.start())) as BaseError;
    testMatch.like(error.params, { target: 'CacheHost', member: 'connectLate' });
    assert.ok(error.$causes[0] instanceof CacheUnavailableError, String(error.$causes[0]));
    assert.equal(lifecycle.state, 'failed');
  });

  test('[cache-t219] a wrong config of a connection attached in a bootstrap hook fails the start', async () => {
    load();
    steps.bootstrap = () => {
      LateMemory.late('late').configure(LateMemoryConfig).attach();
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    const error = (await testTool.rejectionOf(lifecycle.start())) as BaseError;
    assert.ok(error.$causes[0] instanceof ConfigLoadError, String(error.$causes[0]));
  });

  test('[cache-t220] a connection attached while the application runs opens on its first command and closes at shutdown', async () => {
    load();
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    await lifecycle.start();
    const late = FlakyMemory.flaky('runtime').configure(COLD).attach();
    try {
      await late.set('k', 'v', 60);
      assert.equal(late.isConnected, true);
      assert.equal(late.opens, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[cache-t221] an eager connection attached while the application runs that cannot open is logged as an error, and its command fails', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    await lifecycle.start();
    const lines = logger.$testCapture();
    try {
      const late = FlakyMemory.flaky('runtime').configure({ eager: true }).attach();
      late.failOpen = true;
      await testTool.until(() =>
        lines.some((line) => line.message === 'a cache connection attached after the start failed'),
      );
      assert.ok(
        (await testTool.rejectionOf(late.set('k', 'v', 60))) instanceof CacheUnavailableError,
      );
    } finally {
      await lifecycle.stop();
    }
  });

  test('[cache-t222] a bootstrap hook that says before: [CacheHost] attaches in time: the host opens it as any other', async () => {
    load();
    const lifecycle = testTool.lifecycle([CacheHost, EarlySetup]);
    await lifecycle.start();
    try {
      assert.equal(connections.find('cache', 'early')?.isIdle, true);
      await cache.get('early').set('k', 'v', 60);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[cache-t223] a connection attached after the shutdown is not opened', async () => {
    load();
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([CacheHost, AppSetup]);
    await lifecycle.start();
    await lifecycle.stop();
    const late = FlakyMemory.flaky('after').configure({ eager: true }).attach();
    await testTool.flush();
    assert.equal(late.isConnected, false);
    assert.equal(late.opens, 0);
  });
});
