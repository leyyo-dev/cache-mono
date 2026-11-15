import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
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

describe('[2.1] reads', () => {
  it('[2.1.1] a value is loaded once, a missing one too, and both come from the cache then', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.read('9')).toBeUndefined();
    expect(await products.read('9')).toBeUndefined();
    expect(s.loads).toEqual(['1', '9']);
  });

  it('[2.1.2] reads of one id at the same time load it once and share a failure', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    const [a, b] = await Promise.all([products.read('2'), products.read('2')]);
    expect(a).toEqual(b);
    expect(s.loads).toEqual(['2']);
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
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(1);
    await expect(failing.read('1')).rejects.toThrow('store down');
    expect(calls).toBe(2);
  });

  it('[2.1.3] readMany asks the cache once and loads the rest in one call', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      loadMany: s.loadMany,
    });
    await products.read('1');
    const found = await products.readMany(['1', '2', '9', '2']);
    expect([...found.entries()]).toEqual([
      ['1', { id: '1', code: 'ABC' }],
      ['2', { id: '2', code: 'DEF' }],
      ['9', undefined],
    ]);
    await products.readMany(['2', '9']);
    expect(s.loads).toEqual(['1', '2,9']);
  });

  it('[2.1.4] without a cache the source answers every read', async () => {
    CacheMemory.create().configure({ prefix: 't' }).attach();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    await products.forget(['1']);
    expect(s.loads).toEqual(['1', '1']);
  });

  it('[2.1.5] a failing loadMany leaves no joined load unhandled', async () => {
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
      expect(await many).toBeInstanceOf(Error);
      expect(await single).toBeInstanceOf(Error);
      await testTool.settle(10);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('[2.1.6] a kept text that cannot be read is a miss, with a warning, and the load replaces it', async () => {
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
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    await memory.set('product:@:{1}', '{not json', 600);
    await memory.set('product:@:{2}', '{not json', 600);
    const many = await products.readMany(['1', '2']);
    expect(Object.fromEntries(many)).toEqual({
      '1': { id: '1', code: 'ABC' },
      '2': { id: '2', code: 'DEF' },
    });
    expect(await products.readBy('code', 'ABC')).toEqual({ id: '1', code: 'ABC' });
    await memory.set('product:@:{1}', '{not json', 600);
    expect(await products.readBy('code', 'ABC')).toEqual({ id: '1', code: 'ABC' });
    expect(s.loads).toEqual(['1', '1,2', 'code=ABC', 'code=ABC']);
    const lines = warned.mock.calls.map((c) => String(c[0])).join('');
    expect(lines.split('a cached value cannot be read').length).toBe(5);
  });

  it('[2.1.7] a text that cannot be read next to a joined load that fails leaves no rejection unhandled', async () => {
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
      expect(await many).toBeInstanceOf(Error);
      expect(await single).toBeInstanceOf(Error);
      expect(s.loads).toEqual(['2']);
      await testTool.settle(10);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('[2.2] writes', () => {
  it('[2.2.1] forget drops a value and an entry of not found alike', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    await products.read('1');
    await products.read('9');
    await products.forget(['1', '9']);
    await products.read('1');
    await products.read('9');
    expect(s.loads).toEqual(['1', '9', '1', '9']);
  });

  it('[2.2.2] a forget during a load keeps the old value out, and later reads do not join that load', async () => {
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
    expect(gates).toHaveLength(2);
    gates.forEach((g) => {
      g();
    });
    expect((await old)?.version).toBe(1);
    expect((await fresh)?.version).toBe(2);
    const next = products.read('1');
    await testTool.settle();
    gates.slice(2).forEach((g) => {
      g();
    });
    expect((await next)?.version).toBe(2);
  });

  it('[2.2.3] values keep Date and bigint by default, and serialize / deserialize replace the codec', async () => {
    const memory = await open();
    const at = new Date('2026-01-02T03:04:05.000Z');
    const rows = new CacheAside<{ at: Date; amount: bigint; list: Date[] }>({
      name: 'row',
      load: () => Promise.resolve({ at, amount: 12345678901234567890n, list: [at] }),
    });
    await rows.read('1');
    const cached = await rows.read('1');
    expect(cached?.at).toEqual(at);
    expect(cached?.amount).toBe(12345678901234567890n);
    expect(cached?.list[0]).toEqual(at);
    const upper = new CacheAside<string>({
      name: 'upper',
      load: () => Promise.resolve('abc'),
      serialize: (v) => `"${v.toUpperCase()}"`,
      deserialize: (t) => JSON.parse(t) as string,
    });
    await upper.read('1');
    expect(await memory.get('upper:@:{1}')).toBe('"ABC"');
    expect(await upper.read('1')).toBe('ABC');
    const bang = new CacheAside<string>({
      name: 'bang',
      load: () => Promise.resolve('x'),
      serialize: () => '!x',
    });
    await expect(bang.read('1')).rejects.toThrow(DeveloperError);
  });
});

describe('[2.3] links', () => {
  it('[2.3.1] a secondary key leads to the id, keeps the value once, and has no entry of not found', async () => {
    await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    expect(await products.readBy('code', 'ABC')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.readBy('code', 'ABC')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(await products.readBy('code', 'XYZ')).toBeUndefined();
    STORE = new Map([...STORE, ['3', { id: '3', code: 'XYZ' }]]);
    expect(await products.readBy('code', 'XYZ')).toEqual({ id: '3', code: 'XYZ' });
    expect(s.loads).toEqual(['code=ABC', 'code=XYZ', 'code=XYZ']);
    STORE.delete('3');
  });

  it('[2.3.2] a wrong name, a TTL that is not whole seconds, links without idOf and an unknown link are developer errors', async () => {
    const s = source();
    expect(() => new CacheAside({ name: 'Product', load: s.load })).toThrow(DeveloperError);
    expect(() => new CacheAside({ name: 'product', load: s.load, ttlSeconds: 0.5 })).toThrow(
      DeveloperError,
    );
    expect(
      () =>
        new CacheAside<Product>({
          name: 'product',
          load: s.load,
          links: { code: { load: s.byCode, keyOf: (p) => p.code } },
        }),
    ).toThrow(DeveloperError);
    const products = new CacheAside<Product>({ name: 'product', load: s.load });
    await expect(products.readBy('email', 'x@y')).rejects.toThrow(DeveloperError);
  });

  it('[2.3.3] after a change of the code, forget by id is enough: the old code leads nowhere', async () => {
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
    expect(await products.readBy('code', 'DEF')).toBeUndefined();
    expect(await products.readBy('code', 'GHI')).toEqual({ id: '2', code: 'GHI' });
    STORE.set('2', { id: '2', code: 'DEF' });
  });

  it('[2.3.4] the reference of an id keeps its links, and forget drops them with the value', async () => {
    const memory = await open();
    const s = source();
    const products = new CacheAside<Product>({
      name: 'product',
      load: s.load,
      idOf: (p) => p.id,
      links: { code: { load: s.byCode, keyOf: (p) => p.code } },
    });
    await products.readBy('code', 'ABC');
    expect(await memory.get('product:#code:ABC')).toBe('t:product:@:{1}');
    expect(await memory.members('product:$:{1}')).toEqual(['t:product:#code:ABC']);
    await products.forget(['1']);
    expect(await memory.get('product:#code:ABC')).toBeUndefined();
    expect(await memory.get('product:@:{1}')).toBeUndefined();
    expect(await memory.members('product:$:{1}')).toEqual([]);
  });
});

describe('[2.4] a slow cache', () => {
  it('[2.4.1] a read that runs out of its time is a miss: the source answers', async () => {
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
    expect(await products.read('1')).toEqual({ id: '1', code: 'ABC' });
    expect(s.loads).toEqual(['1']);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
