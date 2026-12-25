import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, timeLimits } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  CACHE_DEFAULT_COMMAND_TIMEOUT_MS,
  cache,
  CacheHost,
  CacheTimeoutError,
  CacheUnavailableError,
} from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
});

/** A memory cache whose server never answers a read, like one lost without a reset. */
async function lostOf(name: string, commandTimeoutMs?: number): Promise<CacheMemory> {
  const memory = CacheMemory.create(name)
    .configure({ prefix: 't', ...(commandTimeoutMs === undefined ? {} : { commandTimeoutMs }) })
    .optional()
    .attach();
  await connections.open({
    area: 'cache',
    name,
    open: () => memory.connect(),
    probe: () => memory.ping(),
    unavailable: () => new CacheUnavailableError({ connection: name, op: 'down' }),
  });
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  Object.assign(memory as unknown as Record<string, unknown>, { readOne: never, sendPing: never });
  return memory;
}

describe('command timeout', () => {
  test('[cache-t80] the default is 2 seconds', () => {
    assert.equal(CACHE_DEFAULT_COMMAND_TIMEOUT_MS, 2000);
  });

  test('[cache-t81] a command without an answer fails with CacheTimeoutError and leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = await lostOf('slow', 50);
    const error = await testTool.rejectionOf(() => memory.get('a'));
    assert.ok(error instanceof CacheTimeoutError);
    testMatch.like(error.params, { connection: 'slow', op: 'get' });
    assert.equal(connections.find('cache', 'slow')?.isUp, true);
  });

  test('[cache-t82] the ping is bounded the same way', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = await lostOf('ping', 50);
    await assert.rejects(memory.ping(), CacheTimeoutError);
  });
});

describe('a raw command', () => {
  test('[cache-t239] runRaw opens on first use, bounds and maps a command of the library, tells the connection and hands a late answer to onLate', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = await lostOf('raw', 50);
    assert.equal(await memory.runRaw('script', () => Promise.resolve(7)), 7);
    const answer = Promise.withResolvers<number>();
    const late: number[] = [];
    const error = await testTool.rejectionOf(() =>
      memory.runRaw(
        'script',
        () => answer.promise,
        (value) => late.push(value),
      ),
    );
    assert.ok(error instanceof CacheTimeoutError);
    testMatch.like(error.params, { connection: 'raw', op: 'script', timeoutMs: 50 });
    answer.resolve(8);
    await testTool.settle(1);
    assert.deepEqual(late, [8]);
    const broken = memory.runRaw('script', () => Promise.reject(new Error('socket closed')));
    await assert.rejects(broken, CacheUnavailableError);
    assert.equal(connections.find('cache', 'raw')?.isUp, false);
  });
});

describe('range of the command timeout', () => {
  test('[cache-t83] a command timeout out of 0..2147483647 or not whole is refused', () => {
    for (const commandTimeoutMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
      const code = testTool.codeOf(() =>
        CacheMemory.create('wrong').configure({ prefix: 't', commandTimeoutMs }).attach(),
      );
      assert.equal(code, 'leyyo.cache.invalid-command-timeout', String(commandTimeoutMs));
      cache.$testReset();
    }
  });

  test('[cache-t84] 0, the default and the longest timer are taken', () => {
    for (const commandTimeoutMs of [0, 2000, 2_147_483_647]) {
      const code = testTool.codeOf(() =>
        CacheMemory.create('right').configure({ prefix: 't', commandTimeoutMs }).attach(),
      );
      assert.equal(code, undefined);
      cache.$testReset();
    }
  });
});

describe('closing cache connections', () => {
  test('[cache-t186] a close against a stalled open cleans up the late client', async () => {
    const memory = CacheMemory.create('late-open').configure({ prefix: 't' }).attach();
    const driver = memory as unknown as { open(): Promise<void> };
    const open = driver.open.bind(driver);
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    const delayed = vi.spyOn(driver, 'open').mockImplementationOnce(async () => {
      entered.resolve(undefined);
      await gate.promise;
      await open();
    });
    const connecting = memory.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    await entered.promise;
    const closing = memory.close(40);
    try {
      const exceeded = await timeLimits.outlasts(closing, 150);
      gate.resolve(undefined);
      await closing;
      assert.equal(exceeded, false);
      assert.ok((await connecting) instanceof CacheUnavailableError);
      assert.equal(memory.isConnected, false);
    } finally {
      gate.resolve(undefined);
      await closing;
      delayed.mockRestore();
    }
  });

  test('[cache-t189] a late open gets its own cleanup after a stalled shutdown', async () => {
    const memory = CacheMemory.create('late-cleanup').configure({ prefix: 't' }).attach();
    const driver = memory as unknown as { open(): Promise<void>; shut(): Promise<void> };
    const open = driver.open.bind(driver);
    const shut = driver.shut.bind(driver);
    const opening = Promise.withResolvers<undefined>();
    const shutdown = Promise.withResolvers<undefined>();
    const published = Promise.withResolvers<undefined>();
    const cleaned = Promise.withResolvers<undefined>();
    vi.spyOn(driver, 'open').mockImplementationOnce(async () => {
      await opening.promise;
      await open();
      published.resolve(undefined);
    });
    vi.spyOn(driver, 'shut')
      .mockImplementationOnce(() => shutdown.promise)
      .mockImplementationOnce(async () => {
        await shut();
        cleaned.resolve(undefined);
      });
    const connecting = assert.rejects(memory.connect(), CacheUnavailableError);
    try {
      await memory.close(40);
      opening.resolve(undefined);
      await published.promise;
      await Promise.resolve();
      shutdown.resolve(undefined);
      assert.equal(await timeLimits.outlasts(cleaned.promise, 150), false);
      await connecting;
      assert.equal(memory.isConnected, false);
    } finally {
      opening.resolve(undefined);
      shutdown.resolve(undefined);
      await connecting;
    }
  });

  test('[cache-t187] host shutdown bounds a stalled driver close and closes its peers', async () => {
    const stuck = CacheMemory.create('stuck-close').configure({ prefix: 't' }).attach();
    const healthy = CacheMemory.create('healthy-close').configure({ prefix: 't' }).attach();
    await Promise.all([stuck.connect(), healthy.connect()]);
    const driver = stuck as unknown as { shut(): Promise<void> };
    const shut = driver.shut.bind(driver);
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    // Like the drivers, the client is taken off before the first await; the library hangs after.
    const stalled = vi.spyOn(driver, 'shut').mockImplementationOnce(async () => {
      const detached = shut();
      entered.resolve(undefined);
      await gate.promise;
      await detached;
    });
    const closing = new CacheHost().close({
      stage: 'shutdown',
      signal: new AbortController().signal,
      timeoutMs: 80,
    });
    try {
      await entered.promise;
      assert.equal(await timeLimits.outlasts(closing, 150), false);
      assert.equal(healthy.isConnected, false);
    } finally {
      gate.resolve(undefined);
      await closing;
      stalled.mockRestore();
    }
  });

  test('[cache-t191] a connection whose shutdown was given up opens again; the late end leaves it alone', async () => {
    const memory = CacheMemory.create('given-up-close').configure({ prefix: 't' }).attach();
    await memory.connect();
    const driver = memory as unknown as { shut(): Promise<void> };
    const shut = driver.shut.bind(driver);
    const gate = Promise.withResolvers<undefined>();
    const settled = Promise.withResolvers<undefined>();
    const stalled = vi.spyOn(driver, 'shut').mockImplementationOnce(async () => {
      const detached = shut();
      await gate.promise;
      await detached;
      settled.resolve(undefined);
    });
    try {
      await memory.close(40);
      await memory.connect();
      assert.equal(memory.isConnected, true);
      gate.resolve(undefined);
      await settled.promise;
      await testTool.flush();
      assert.equal(memory.isConnected, true);
      await memory.set('k', 'v', 60);
      assert.equal(await memory.get('k'), 'v');
      await memory.close();
      assert.equal(memory.isConnected, false);
    } finally {
      gate.resolve(undefined);
      stalled.mockRestore();
    }
  });

  test('[cache-t192] an open that outlasts its close is given up; a later connect opens anew', async () => {
    const memory = CacheMemory.create('given-up-open').configure({ prefix: 't' }).attach();
    const driver = memory as unknown as { open(): Promise<void> };
    const open = driver.open.bind(driver);
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    const delayed = vi.spyOn(driver, 'open').mockImplementationOnce(async () => {
      entered.resolve(undefined);
      await gate.promise;
      await open();
    });
    const first = memory.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    try {
      await entered.promise;
      await memory.close(40);
      await memory.connect();
      assert.equal(memory.isConnected, true);
      // The abandoned attempt settles late: it must not close the newer connection.
      gate.resolve(undefined);
      assert.ok((await first) instanceof CacheUnavailableError);
      await testTool.flush();
      assert.equal(memory.isConnected, true);
      await memory.close();
    } finally {
      gate.resolve(undefined);
      await first;
      delayed.mockRestore();
    }
  });
});
