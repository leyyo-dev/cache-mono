import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { asl, DeveloperError, hub } from '@leyyo/core';
import { cache, CacheQuotaError, CacheServerError, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { CacheAside } from '@leyyo/cache-aside';

interface Product {
  readonly id: string;
  readonly code: string;
}

let STORE = new Map<string, Product>([
  ['1', { id: '1', code: 'ABC' }],
  ['2', { id: '2', code: 'DEF' }],
]);

/** A source that counts its loads. */
const source = () => {
  const loads: string[] = [];
  return {
    loads,
    load: async (id: string): Promise<Product | undefined> => {
      loads.push(id);
      await Promise.resolve();
      return STORE.get(id);
    },
    loadMany: async (ids: readonly string[]): Promise<ReadonlyMap<string, Product>> => {
      loads.push(ids.join(','));
      await Promise.resolve();
      return new Map(
        ids.flatMap((id) => {
          const product = STORE.get(id);
          return product === undefined ? [] : [[id, product] as const];
        }),
      );
    },
    byCode: async (code: string): Promise<Product | undefined> => {
      loads.push(`code=${code}`);
      await Promise.resolve();
      return [...STORE.values()].find((p) => p.code === code);
    },
  };
};

const open = async (): Promise<CacheMemory> => {
  const memory = CacheMemory.create().configure({ prefix: 't' }).attach();
  await memory.connect();
  return memory;
};

afterEach(() => {
  cache.$testReset();
});

describe('reads', () => {
  test('[cache-t20] a value is loaded once, a missing one too, and both come from the cache then', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    assert.equal(await products.read('9'), undefined);
    assert.equal(await products.read('9'), undefined);
    testMatch.same(s.loads, ['1', '9']);
  });

  test('[cache-t21] reads of one id at the same time load it once and share a failure', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    const [a, b] = await Promise.all([products.read('2'), products.read('2')]);
    testMatch.same(a, b);
    testMatch.same(s.loads, ['2']);
    let calls = 0;
    const failing = new CacheAside<Product>({
      name: 'failing',
      load: async () => {
        calls++;
        await Promise.resolve();
        throw new Error('store down');
      },
    });
    const results = await Promise.allSettled([failing.read('1'), failing.read('1')]);
    testMatch.same(
      results.map((r) => r.status),
      ['rejected', 'rejected'],
    );
    assert.equal(calls, 1);
    await assert.rejects(failing.read('1'), { message: /store down/ });
    assert.equal(calls, 2);
  });

  test('[cache-t22] readMany asks the cache once and loads the rest in one call', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      loadMany: s.loadMany,
    });
    await products.read('1');
    const found = await products.readMany(['1', '2', '9', '2']);
    testMatch.same(
      [...found.entries()],
      [
        ['1', { id: '1', code: 'ABC' }],
        ['2', { id: '2', code: 'DEF' }],
        ['9', undefined],
      ],
    );
    await products.readMany(['2', '9']);
    testMatch.same(s.loads, ['1', '2,9']);
  });

  test('[cache-t23] without a cache the source answers every read', async () => {
    CacheMemory.create().configure({ prefix: 't' }).attach();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    await products.forget(['1']);
    testMatch.same(s.loads, ['1', '1']);
  });

  test('[cache-t24] a failing loadMany leaves no joined load unhandled', async () => {
    await open();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => {
      unhandled.push(e);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let fail: (e: Error) => void = () => undefined;
      const products = new CacheAside<Product>({
        name: 'product',
        load: () =>
          new Promise<Product | undefined>((_resolve, reject) => {
            fail = reject;
          }),
        loadMany: async () => {
          await Promise.resolve();
          throw new Error('batch down');
        },
      });
      const single = testTool.rejectionOf(products.read('1'));
      await testTool.settle();
      const many = testTool.rejectionOf(products.readMany(['1', '2']));
      await testTool.settle();
      fail(new Error('single down'));
      assert.ok((await many) instanceof Error);
      assert.ok((await single) instanceof Error);
      await testTool.settle(10);
      testMatch.same(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('[cache-t25] a kept text that cannot be read is a miss, with a warning, and the load replaces it', async () => {
    const memory = await open();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => {
      warned.mockRestore();
    });
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      loadMany: s.loadMany,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    await memory.set('product:@:{1}', '{not json', 600);
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    await memory.set('product:@:{1}', '{not json', 600);
    await memory.set('product:@:{2}', '{not json', 600);
    const many = await products.readMany(['1', '2']);
    testMatch.same(Object.fromEntries(many), {
      '1': { id: '1', code: 'ABC' },
      '2': { id: '2', code: 'DEF' },
    });
    testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
    await memory.set('product:@:{1}', '{not json', 600);
    testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
    testMatch.same(s.loads, ['1', '1,2', 'code=ABC', 'code=ABC']);
    const lines = warned.mock.calls.map((c) => String(c[0])).join('');
    assert.equal(lines.split('a cached value cannot be read').length, 5);
  });

  test('[cache-t26] a text that cannot be read next to a joined load that fails leaves no rejection unhandled', async () => {
    const memory = await open();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => {
      warned.mockRestore();
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => {
      unhandled.push(e);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let fail: (e: Error) => void = () => undefined;
      const s = source();
      const products = new CacheAside<Product>({
        name: 'product',
        load: () =>
          new Promise<Product | undefined>((_resolve, reject) => {
            fail = reject;
          }),
        loadMany: s.loadMany,
      });
      const single = testTool.rejectionOf(products.read('1'));
      await testTool.settle();
      await memory.set('product:@:{2}', '{not json', 600);
      // 1 joins the running load; 2 cannot be read and is loaded again.
      const many = testTool.rejectionOf(products.readMany(['1', '2']));
      await testTool.settle();
      fail(new Error('single down'));
      assert.ok((await many) instanceof Error);
      assert.ok((await single) instanceof Error);
      testMatch.same(s.loads, ['2']);
      await testTool.settle(10);
      testMatch.same(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('writes', () => {
  test('[cache-t27] forget drops a value and an entry of not found alike', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    await products.read('1');
    await products.read('9');
    await products.forget(['1', '9']);
    await products.read('1');
    await products.read('9');
    testMatch.same(s.loads, ['1', '9', '1', '9']);
  });

  test('[cache-t28] a forget during a load keeps the old value out, and later reads do not join that load', async () => {
    await open();
    let version = 1;
    const gates: (() => void)[] = [];
    const products = new CacheAside<{ id: string; version: number }>({
      name: 'versioned',
      load: async (id) => {
        const seen = version;
        await new Promise<void>((resolve) => gates.push(resolve));
        return { id, version: seen };
      },
    });
    const old = products.read('1');
    await testTool.settle();
    version = 2;
    await products.forget(['1']);
    const fresh = products.read('1');
    await testTool.settle();
    assert.equal(gates.length, 2);
    gates.forEach((g) => {
      g();
    });
    assert.equal((await old)?.version, 1);
    assert.equal((await fresh)?.version, 2);
    const next = products.read('1');
    await testTool.settle();
    gates.slice(2).forEach((g) => {
      g();
    });
    assert.equal((await next)?.version, 2);
  });

  test('[cache-t29] values keep Date and bigint by default, and serialize / deserialize replace the codec', async () => {
    const memory = await open();
    const at = new Date('2026-01-02T03:04:05.000Z');
    const rows = new CacheAside<{ at: Date; amount: bigint; list: Date[] }>({
      name: 'row',
      load: () => Promise.resolve({ at, amount: 12345678901234567890n, list: [at] }),
    });
    await rows.read('1');
    const cached = await rows.read('1');
    testMatch.same(cached?.at, at);
    assert.equal(cached?.amount, 12345678901234567890n);
    testMatch.same(cached.list[0], at);
    const upper = new CacheAside<string>({
      name: 'upper',
      load: () => Promise.resolve('abc'),
      serialize: (v) => `"${v.toUpperCase()}"`,
      deserialize: (t) => JSON.parse(t) as string,
    });
    await upper.read('1');
    assert.equal(await memory.get('upper:@:{1}'), '"ABC"');
    assert.equal(await upper.read('1'), 'ABC');
    const bang = new CacheAside<string>({
      name: 'bang',
      load: () => Promise.resolve('x'),
      serialize: () => '!x',
    });
    await assert.rejects(bang.read('1'), DeveloperError);
  });
});

describe('links', () => {
  test('[cache-t30] a secondary key leads to the id, keeps the value once, and an insert ends its entry of not found', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
    testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    assert.equal(await products.readBy('code', 'XYZ'), undefined);
    STORE = new Map([...STORE, ['3', { id: '3', code: 'XYZ' }]]);
    // The invalidation of the insert.
    await products.forget(['3']);
    testMatch.same(await products.readBy('code', 'XYZ'), { id: '3', code: 'XYZ' });
    testMatch.same(s.loads, ['code=ABC', 'code=XYZ', 'code=XYZ']);
    STORE.delete('3');
  });

  test('[cache-t31] a wrong name, a TTL that is not whole seconds, links without idOf and an unknown link are developer errors', async () => {
    const s = source();
    assert.throws(() => new CacheAside({ name: 'Product', load: s.load }), DeveloperError);
    assert.throws(
      () => new CacheAside({ name: 'product', load: s.load, ttlSeconds: 0.5 }),
      DeveloperError,
    );
    assert.throws(
      () =>
        new CacheAside<Product>({
          name: 'product',
          load: s.load,
          links: { code: { load: s.byCode, keyOf: (p) => p.code } },
        }),
      DeveloperError,
    );
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    await assert.rejects(products.readBy('email', 'x@y'), DeveloperError);
  });

  test('[cache-t32] after a change of the code, forget by id is enough: the old code leads nowhere', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    await products.readBy('code', 'DEF');
    STORE = new Map([...STORE, ['2', { id: '2', code: 'GHI' }]]);
    await products.forget(['2']);
    assert.equal(await products.readBy('code', 'DEF'), undefined);
    testMatch.same(await products.readBy('code', 'GHI'), { id: '2', code: 'GHI' });
    STORE.set('2', { id: '2', code: 'DEF' });
  });

  test('[cache-t33] the reference of an id keeps its links, and forget drops them with the value', async () => {
    const memory = await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    await products.readBy('code', 'ABC');
    assert.equal(await memory.get('product:#code:ABC'), 't:product:@:{1}');
    testMatch.same(await memory.members('product:$:{1}'), ['t:product:#code:ABC']);
    await products.forget(['1']);
    assert.equal(await memory.get('product:#code:ABC'), undefined);
    assert.equal(await memory.get('product:@:{1}'), undefined);
    testMatch.same(await memory.members('product:$:{1}'), []);
  });
});

describe('not found by a secondary key', () => {
  test('[cache-t145] a key not found is kept for missingTtlSeconds, read at once by concurrent reads, and a failing load keeps nothing', async () => {
    const memory = await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
      missingTtlSeconds: 120,
    });
    const set = vi.spyOn(memory, 'set');
    onTestFinished(() => {
      set.mockRestore();
    });
    const both = await Promise.all([
      products.readBy('code', 'NONE'),
      products.readBy('code', 'NONE'),
    ]);
    testMatch.same(both, [undefined, undefined]);
    assert.equal(await products.readBy('code', 'NONE'), undefined);
    testMatch.same(s.loads, ['code=NONE']);
    assert.match((await memory.get('product:!code:NONE')) ?? '', /^!\d+$/);
    testMatch.same(
      set.mock.calls.map(([key, , ttl]) => [key, ttl]),
      [['product:!code:NONE', 120]],
    );
    // Another link loader that fails: nothing is kept, the next read asks again.
    let calls = 0;
    const failing = new CacheAside<Product>({
      name: 'failing',
      load: s.load,
      idOf: (p) => p.id,
      links: {
        code: {
          load: async () => {
            calls++;
            await Promise.resolve();
            throw new DeveloperError('test.cache.aside.store-down');
          },
          keyOf: (p) => p.code,
        },
      },
    });
    await assert.rejects(failing.readBy('code', 'NONE'), DeveloperError);
    assert.equal(await memory.get('failing:!code:NONE'), undefined);
    await assert.rejects(failing.readBy('code', 'NONE'), DeveloperError);
    assert.equal(calls, 2);
  });

  test('[cache-t147] a load of a pod whose clock runs ahead cannot put the old value back over a forget, within clockSkewMs', async () => {
    await open();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const run = async (clockSkewMs: number | undefined): Promise<number | undefined> => {
      let version = 1;
      const gates: (() => void)[] = [];
      const name = `skew-${String(clockSkewMs ?? 'default')}`;
      const make = (): CacheAside<{ version: number }> =>
        new CacheAside<{ version: number }>({
          name,
          load: async () => {
            const seen = version;
            await new Promise<void>((resolve) => gates.push(resolve));
            return { version: seen };
          },
          ...(clockSkewMs === undefined ? {} : { clockSkewMs }),
        });
      const podA = make();
      const podB = make();
      // Pod A's clock is 500 ms ahead; its load reads the old record.
      now += 500;
      const old = podA.read('1');
      await testTool.settle();
      now -= 500;
      // Pod B writes the record and forgets it, by its own clock.
      version = 2;
      await podB.forget(['1']);
      gates[0]?.();
      assert.equal((await old)?.version, 1);
      // What pod A's load left is what a later read of pod B finds.
      now += 5_000;
      const next = podB.read('1');
      await testTool.settle();
      gates[1]?.();
      return (await next)?.version;
    };
    // Within the skew (1000 ms by default) the old value stays out.
    assert.equal(await run(undefined), 2);
    // The limit: with clocks further apart than clockSkewMs, the old value wins until its TTL.
    assert.equal(await run(0), 1);
    assert.throws(
      () => new CacheAside({ name: 'bad', load: () => Promise.resolve(1), clockSkewMs: -1 }),
      testMatch.error({ code: 'leyyo.cache.aside.invalid-clock-skew' }),
    );
  });

  test('[cache-t146] a forget during a load of a key not found leaves its entry a miss, also for another pod', async () => {
    await open();
    const gates: (() => void)[] = [];
    const store: { found?: Product } = {};
    const loads: string[] = [];
    const make = (): CacheAside<Product> =>
      new CacheAside<Product>({
        name: 'product',
        load: () => Promise.resolve(undefined),
        idOf: (p) => p.id,
        links: {
          code: {
            load: async (code) => {
              loads.push(code);
              const seen = store.found;
              await new Promise<void>((resolve) => gates.push(resolve));
              return seen;
            },
            keyOf: (p) => p.code,
          },
        },
      });
    const podA = make();
    const podB = make();
    const old = podA.readBy('code', 'NEW');
    await testTool.settle();
    // The record is inserted while the load runs; another pod writes it and forgets its id.
    store.found = { id: '7', code: 'NEW' };
    await podB.forget(['7']);
    gates[0]?.();
    assert.equal(await old, undefined);
    // The entry of not found the old load left is older than the forget: both pods load again.
    const fresh = podB.readBy('code', 'NEW');
    await testTool.settle();
    gates[1]?.();
    testMatch.same(await fresh, { id: '7', code: 'NEW' });
    testMatch.same(loads, ['NEW', 'NEW']);
  });
});

describe('a slow cache', () => {
  test('[cache-t34] a read that runs out of its time is a miss: the source answers', async () => {
    const memory = CacheMemory.create().configure({ prefix: 't', commandTimeoutMs: 50 }).attach();
    await memory.connect();
    const never = (): Promise<never> => new Promise<never>(() => undefined);
    // A server lost without a reset: no answer ever comes.
    Object.assign(memory as unknown as Record<string, unknown>, {
      readOne: never,
      readMany: never,
    });
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load, idOf: (p) => p.id });
    const startedAt = Date.now();
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    testMatch.same(s.loads, ['1']);
    assert.ok(Date.now() - startedAt < 1000);
  });
});

describe('loads by a secondary key', () => {
  test('[cache-t35] a link loader that throws at once fails that read only; the next one loads again', async () => {
    await open();
    let calls = 0;
    const products = new CacheAside<Product>({
      name: 'product',
      load: () => Promise.resolve(undefined),
      idOf: (p) => p.id,
      links: {
        code: {
          // A plain function that throws before it returns a promise.
          load: (code) => {
            calls++;
            if (calls === 1) {
              throw new DeveloperError('test.cache.aside.bad-code', { code });
            }
            return Promise.resolve(STORE.get('1'));
          },
          keyOf: (p) => p.code,
        },
      },
    });
    await assert.rejects(products.readBy('code', 'ABC'), DeveloperError);
    testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
    assert.equal(calls, 2);
  });

  test('[cache-t36] a forget during a link load keeps the old value out, and later reads do not join that load', async () => {
    const memory = await open();
    let version = 1;
    const gates: (() => void)[] = [];
    const products = new CacheAside<{ id: string; code: string; version: number }>({
      name: 'versioned',
      load: (id) => Promise.resolve({ id, code: 'ABC', version }),
      idOf: (p) => p.id,
      links: {
        code: {
          load: async (code) => {
            const seen = version;
            await new Promise<void>((resolve) => gates.push(resolve));
            return { id: '1', code, version: seen };
          },
          keyOf: (p) => p.code,
        },
      },
    });
    const old = products.readBy('code', 'ABC');
    await testTool.settle();
    version = 2;
    await products.forget(['1']);
    const fresh = products.readBy('code', 'ABC');
    await testTool.settle();
    // The read after forget runs a load of its own.
    assert.equal(gates.length, 2);
    gates[0]?.();
    assert.equal((await old)?.version, 1);
    // The old load did not write: the value is still retired.
    assert.equal(await memory.get('versioned:@:{1}'), undefined);
    gates[1]?.();
    assert.equal((await fresh)?.version, 2);
    // Written, unless it started in the millisecond of the forget; then this read loads again.
    const next = products.readBy('code', 'ABC');
    await testTool.settle();
    gates.slice(2).forEach((g) => {
      g();
    });
    assert.equal((await next)?.version, 2);
  });

  test('[cache-t37] a cache at a limit or refusing a command only costs a load; forget is skipped', async () => {
    const memory = await open();
    const failures = [
      new CacheQuotaError({ connection: 'main', op: 'get' }),
      new CacheServerError({ connection: 'main', op: 'get' }),
    ];
    for (const failure of failures) {
      const fail = (): Promise<never> => Promise.reject(failure);
      const spies = [
        vi.spyOn(memory, 'get').mockImplementation(fail),
        vi.spyOn(memory, 'setIfNewer').mockImplementation(fail),
        vi.spyOn(memory, 'follow').mockImplementation(fail),
        vi.spyOn(memory, 'setLinked').mockImplementation(fail),
        vi.spyOn(memory, 'retire').mockImplementation(fail),
      ];
      onTestFinished(() => {
        spies.forEach((spy) => {
          spy.mockRestore();
        });
      });
      const s = source();
      const products = new CacheAside<Product>({
        name: 'product',
        load: s.load,
        idOf: (p) => p.id,
        links: { code: { load: s.byCode, keyOf: (p) => p.code } },
      });
      testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
      testMatch.same(await products.readBy('code', 'ABC'), { id: '1', code: 'ABC' });
      await assert.doesNotReject(products.forget(['1']));
      testMatch.same(s.loads, ['1', 'code=ABC']);
      spies.forEach((spy) => {
        spy.mockRestore();
      });
    }
  });
});

describe('local layer', () => {
  test('[cache-t148] cache: false keeps values and "not found" in the process, at most maxEntries', async () => {
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      cache: false,
      local: { maxEntries: 2 },
    });
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    assert.equal(await products.read('9'), undefined);
    testMatch.same(await products.read('1'), { id: '1', code: 'ABC' });
    assert.equal(await products.read('9'), undefined);
    testMatch.same(s.loads, ['1', '9']);
    // A third id pushes out the least recently read one (1 was read before 9).
    await products.read('2');
    await products.read('1');
    testMatch.same(s.loads, ['1', '9', '2', '1']);
    // forget drops it, so the next read loads again.
    await products.forget(['2']);
    await products.read('2');
    testMatch.same(s.loads, ['1', '9', '2', '1', '2']);
    testMatch.same(
      await products.readMany(['1', '2', '3']),
      new Map([
        ['1', { id: '1', code: 'ABC' }],
        ['2', { id: '2', code: 'DEF' }],
        ['3', undefined],
      ]),
    );
  });

  test('[cache-t202] flightScope request joins the reads of one call and its forks, never of another call (cache-18)', async () => {
    const loads: string[] = [];
    let release = (): void => undefined;
    const make = (flightScope: 'process' | 'request'): CacheAside<Product> => {
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return new CacheAside<Product>({
        name: 'product',
        cache: false,
        local: { maxEntries: 10 },
        flightScope,
        load: async (id) => {
          loads.push(id);
          await gate;
          return { id, code: 'ABC' };
        },
      });
    };
    const inCall = <R>(work: () => Promise<R>): Promise<R> => asl.run('test', work);
    const readsOf = (products: CacheAside<Product>): Promise<unknown>[] => [
      inCall(() =>
        Promise.all([
          products.read('1'),
          products.read('1'),
          asl.fork('job', () => products.read('1')),
        ]),
      ),
      inCall(() => products.read('1')),
    ];
    // Per call: one load for the first call and its fork, one for the other call.
    const scoped = make('request');
    const scopedReads = readsOf(scoped);
    await new Promise((resolve) => setTimeout(resolve, 5));
    testMatch.same(loads, ['1', '1']);
    release();
    await Promise.all(scopedReads);
    // The process (the default): one load for both calls.
    loads.length = 0;
    const shared = make('process');
    const sharedReads = readsOf(shared);
    await new Promise((resolve) => setTimeout(resolve, 5));
    testMatch.same(loads, ['1']);
    release();
    await Promise.all(sharedReads);
    // A forget of another call cannot drop the load of this one: its value is answered but not
    // kept, so the next read loads again.
    loads.length = 0;
    const forgotten = make('request');
    const read = inCall(() => forgotten.read('2'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await inCall(() => forgotten.forget(['2']));
    release();
    testMatch.same(await read, { id: '2', code: 'ABC' });
    testMatch.same(await inCall(() => forgotten.read('2')), { id: '2', code: 'ABC' });
    testMatch.same(loads, ['2', '2']);
  });

  test('[cache-t149] broadcast: a forget is published, and every pod drops the ids it hears', async () => {
    const heard: ((topic: string, key: string | undefined, data: unknown) => Promise<void>)[] = [];
    hub.useTopics({
      subscribe: (_topics, handler) => {
        heard.push(handler);
        return Promise.resolve(() => Promise.resolve());
      },
    });
    onTestFinished(async () => {
      await hub.stop();
      hub.$testReset();
    });
    const published: unknown[] = [];
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      cache: false,
      local: { maxEntries: 10 },
      broadcast: {
        topic: 'catalog.product-forgotten',
        publish: (topic, data) => {
          published.push({ topic, data });
          return Promise.resolve();
        },
      },
    });
    await hub.start();
    await hub.whenSynced();
    await products.read('1');
    await products.forget(['1']);
    testMatch.same(published, [
      { topic: 'catalog.product-forgotten', data: { name: 'product', ids: ['1'] } },
    ]);
    await products.read('1');
    // Another pod forgot it: the local copy goes, the next read loads.
    const deliver = heard.at(-1);
    assert.ok(deliver);
    await deliver('catalog.product-forgotten', undefined, { name: 'product', ids: ['1'] });
    await deliver('catalog.product-forgotten', undefined, { name: 'other', ids: ['1'] });
    await products.read('1');
    testMatch.same(s.loads, ['1', '1', '1']);
    // After close it hears nothing: a forget of another pod no longer drops its copy.
    products.close();
    await products.read('1');
    await deliver('catalog.product-forgotten', undefined, { name: 'product', ids: ['1'] });
    await products.read('1');
    testMatch.same(s.loads, ['1', '1', '1', '1']);
  });

  test('[cache-t166] a read of the cache that a forget overtakes keeps its old value out of the local layer', async () => {
    const memory = await open();
    let version = 1;
    const load = (id: string): Promise<{ id: string; version: number }> =>
      Promise.resolve({ id, version });
    // Another pod (no local layer) put version 1 into the cache.
    await new CacheAside<{ id: string; version: number }>({ name: 'versioned', load }).read('1');
    const products = new CacheAside<{ id: string; version: number }>({
      name: 'versioned',
      load,
      local: { maxEntries: 10 },
    });
    // The cache answers version 1, then the answer waits until the forget is done (the memory
    // cache reads several keys one by one too).
    const target = memory as unknown as Record<
      string,
      (key: string) => Promise<string | undefined>
    >;
    const readOne = target['readOne']?.bind(memory);
    assert.ok(readOne !== undefined);
    const gates: (() => void)[] = [];
    target['readOne'] = async (key: string) => {
      const text = await readOne(key);
      await new Promise<void>((resolve) => gates.push(resolve));
      return text;
    };
    const single = products.read('1');
    const many = products.readMany(['1']);
    await testTool.settle();
    assert.equal(gates.length, 2);
    version = 2;
    await products.forget(['1']);
    gates.forEach((g) => {
      g();
    });
    // Both reads started before the forget: they answer what the cache had.
    assert.equal((await single)?.version, 1);
    assert.equal((await many).get('1')?.version, 1);
    target['readOne'] = readOne;
    // The local layer did not keep it: the next read misses the cache (retired) and loads.
    assert.equal((await products.read('1'))?.version, 2);
  });

  test('[cache-t240] a read while a forget runs never puts the old value back into the local layer; the shared cache is retired before the other pods hear of it', async () => {
    const memory = await open();
    let version = 1;
    const load = (id: string): Promise<{ id: string; version: number }> =>
      Promise.resolve({ id, version });
    const heard: (string | undefined)[] = [];
    const products = new CacheAside<{ id: string; version: number }>({
      name: 'raced',
      load,
      local: { maxEntries: 10 },
      broadcast: {
        topic: 'cache.forgotten',
        publish: async () => {
          heard.push(await memory.get('raced:@:{1}'));
          // The next read of a busy key, while the broker answers.
          await products.read('1');
          await testTool.settle(5);
        },
      },
    });
    onTestFinished(() => {
      products.close();
    });
    await products.read('1');
    version = 2;
    // The time of the first load has passed the clock skew of the forget.
    await products.forget(['1']);
    assert.ok(heard[0]?.includes('"version":1') !== true);
    assert.equal((await products.read('1'))?.version, 2);
  });

  test('[cache-t241] a forget that a failing cache missed is retired once the cache answers, and its time stays that of the forget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const memory = await open();
    let version = 1;
    const load = (id: string): Promise<{ id: string; version: number }> =>
      Promise.resolve({ id, version });
    const pods = [1, 2].map(
      () => new CacheAside<{ id: string; version: number }>({ name: 'missed', load }),
    );
    onTestFinished(() => {
      pods.forEach((p) => {
        p.close();
      });
    });
    const [writer, other] = pods;
    assert.ok(writer !== undefined && other !== undefined);
    await writer.read('1');
    version = 2;
    const retire = vi
      .spyOn(memory, 'retire')
      .mockRejectedValue(new CacheUnavailableError({ connection: 'main', op: 'retire' }));
    const at = Date.now();
    await writer.forget(['1']);
    assert.equal((await other.read('1'))?.version, 1);
    // Still down at the first try, back at the second.
    await vi.advanceTimersByTimeAsync(1100);
    retire.mockRestore();
    const retired = vi.spyOn(memory, 'retire');
    await vi.advanceTimersByTimeAsync(2100);
    assert.equal((await other.read('1'))?.version, 2);
    assert.deepEqual(
      retired.mock.calls.map(([, revision]) => revision),
      [at + 1001],
    );
    // Nothing is left to try.
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(retired.mock.calls.length, 1);
  });

  test('[cache-t150] the layers are checked together when a cache-aside is made', () => {
    const s = source();
    const keyOf = (work: () => unknown): string | undefined =>
      (testTool.errorOf(work) as DeveloperError | undefined)?.message;
    for (const [options, message] of [
      [{ cache: false }, /needs its local layer/],
      [{ local: { maxEntries: 0 } }, /whole number of entries/],
      [
        { broadcast: { topic: 'a.b-forgotten', publish: () => Promise.resolve() } },
        /local layer needs/,
      ],
      [
        {
          cache: false,
          local: { maxEntries: 5 },
          idOf: (p: Product) => p.id,
          links: { code: { load: s.byCode, keyOf: (p: Product) => p.code } },
        },
        /Links need a cache/,
      ],
    ] as const) {
      assert.match(
        keyOf(() => new CacheAside<Product>({ name: 'product', load: s.load, ...options })) ?? '',
        message,
      );
    }
  });
});
