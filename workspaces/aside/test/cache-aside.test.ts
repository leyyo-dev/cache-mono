import { afterEach, describe, expect, it } from 'vitest';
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
    expect(await memory.get('product:#code:ABC')).toBe('t:product:@:1');
    expect((await memory.members('product:$:1')).sort()).toEqual([
      't:product:#code:ABC',
      't:product:@:1',
    ]);
    await products.forget(['1']);
    expect(await memory.get('product:#code:ABC')).toBeUndefined();
    expect(await memory.get('product:@:1')).toBeUndefined();
    expect(await memory.members('product:$:1')).toEqual([]);
  });
});
