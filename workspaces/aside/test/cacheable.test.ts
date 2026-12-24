import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { asl, defineAslRules, testResets } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { CacheEvict, Cacheable, cacheableDefaults } from '@leyyo/cache-aside';

const tenant = defineAslRules<{ id: string; email: string }>('test.cache.Tenant', {
  id: 'leyyo.core.PlainText',
  email: { type: 'leyyo.core.PlainText', pii: true },
});

const open = async (): Promise<CacheMemory> => {
  const memory = CacheMemory.create().configure({ prefix: 't' }).attach();
  await memory.connect();
  return memory;
};

afterEach(async () => {
  cache.$testReset();
  await testResets.$testRun();
});

/** Runs `fn` in a call of a tenant. */
const asTenant = <R>(id: string | undefined, fn: () => R, email?: string): R =>
  asl.run('http', () => {
    if (id !== undefined) {
      tenant.set('id', id);
    }
    if (email !== undefined) {
      tenant.set('email', email);
    }
    return fn();
  });

/** A service whose methods name no `context`: keyed by `cacheableDefaults`, or shared on purpose. */
class CatalogService {
  readonly calls: string[] = [];

  @Cacheable({ name: 'catalog' })
  async item(sku: string): Promise<string> {
    this.calls.push(`${String(asl.find(tenant.tokens.id))}:${sku}`);
    await Promise.resolve();
    return `${String(asl.find(tenant.tokens.id))}-${sku}`;
  }

  @CacheEvict({ name: 'catalog' })
  async setItem(sku: string): Promise<void> {
    await Promise.resolve();
    this.calls.push(`set:${sku}`);
  }

  @Cacheable({ name: 'currencies', context: [] })
  async currencies(region: string): Promise<string> {
    this.calls.push(`${String(asl.find(tenant.tokens.id))}:${region}`);
    await Promise.resolve();
    return `${region}-list`;
  }
}

class RateService {
  readonly calls: string[] = [];
  rates = new Map<string, number>([['USD-TRY', 34]]);

  @Cacheable({ name: 'fx-rate' })
  async rate(pair: string): Promise<number | undefined> {
    this.calls.push(pair);
    await Promise.resolve();
    return this.rates.get(pair);
  }

  @CacheEvict({ name: 'fx-rate' })
  async setRate(pair: string, rate: number): Promise<void> {
    await Promise.resolve();
    this.rates.set(pair, rate);
  }

  @Cacheable({ name: 'fx-pair', key: (from: string, to: string) => `${from}-${to}` })
  async pair(from: string, to: string): Promise<string> {
    this.calls.push(`${from}/${to}`);
    await Promise.resolve();
    return `${from}${to}`;
  }

  @Cacheable({ name: 'fx-bad' })
  async noKey(from: string, to: string): Promise<string> {
    await Promise.resolve();
    return `${from}${to}`;
  }

  @Cacheable({ name: 'fx-sync' })
  syncRate(pair: string): number {
    return pair.length;
  }
}

class PriceService {
  readonly calls: string[] = [];

  @Cacheable({ name: 'price', context: [tenant.tokens.id] })
  async price(sku: string): Promise<string> {
    this.calls.push(`${String(asl.find(tenant.tokens.id))}:${sku}`);
    await Promise.resolve();
    return `${String(asl.find(tenant.tokens.id))}-${sku}`;
  }

  @CacheEvict({ name: 'price' })
  async setPrice(sku: string): Promise<void> {
    await Promise.resolve();
    this.calls.push(`set:${sku}`);
  }

  @Cacheable({ name: 'profile', context: [tenant.tokens.email] })
  async profile(id: string): Promise<string> {
    this.calls.push(id);
    await Promise.resolve();
    return id;
  }
}

describe('@Cacheable', () => {
  test('[cache-t38] a call is answered by the method once, then from the cache; a missing value too', async () => {
    await open();
    const service = new RateService();
    assert.equal(await service.rate('USD-TRY'), 34);
    assert.equal(await service.rate('USD-TRY'), 34);
    assert.equal(await service.rate('EUR-TRY'), undefined);
    assert.equal(await service.rate('EUR-TRY'), undefined);
    assert.deepEqual(service.calls, ['USD-TRY', 'EUR-TRY']);
  });

  test('[cache-t39] calls of one key at the same time run the method once', async () => {
    await open();
    const service = new RateService();
    const answers = await Promise.all([service.rate('USD-TRY'), service.rate('USD-TRY')]);
    assert.deepEqual(answers, [34, 34]);
    assert.deepEqual(service.calls, ['USD-TRY']);
  });

  test('[cache-t40] @CacheEvict drops the key after the method, so the next call loads again', async () => {
    await open();
    const service = new RateService();
    await service.rate('USD-TRY');
    await service.setRate('USD-TRY', 35);
    assert.equal(await service.rate('USD-TRY'), 35);
    assert.deepEqual(service.calls, ['USD-TRY', 'USD-TRY']);
  });

  test('[cache-t151] @CacheEvict drops the key on a pod that never read the name: another pod put it into the shared cache', async () => {
    const first = await open();
    const service = new RateService();
    await service.rate('USD-TRY');
    const shared = new Map(first.native.entries);
    // A fresh pod: its cache-asides are not made yet; the shared cache keeps the value.
    cache.$testReset();
    await testResets.$testRun();
    const second = await open();
    for (const [key, entry] of shared) {
      second.native.entries.set(key, entry);
    }
    await service.setRate('USD-TRY', 35);
    assert.equal(await service.rate('USD-TRY'), 35);
    assert.deepEqual(service.calls, ['USD-TRY', 'USD-TRY']);
  });

  test('[cache-t152] @CacheEvict of a name no @Cacheable has is a developer error', async () => {
    await open();
    class Orphan {
      @CacheEvict({ name: 'never-cached' })
      async drop(id: string): Promise<string> {
        return Promise.resolve(id);
      }
    }
    assert.equal(
      await testTool.rejectionCodeOf(() => new Orphan().drop('a')),
      'leyyo.cache.aside.evict-unknown',
    );
  });

  test('[cache-t41] key makes the key of other arguments; without it they are a developer error', async () => {
    await open();
    const service = new RateService();
    await service.pair('USD', 'TRY');
    await service.pair('USD', 'TRY');
    assert.deepEqual(service.calls, ['USD/TRY']);
    assert.equal(
      await testTool.rejectionCodeOf(() => service.noKey('USD', 'TRY')),
      'leyyo.cache.aside.no-key',
    );
  });

  test('[cache-t42] a method that returns no promise is a developer error', async () => {
    await open();
    const service = new RateService();
    assert.equal(
      await testTool.rejectionCodeOf(
        () => service.syncRate('USD-TRY') as unknown as Promise<number>,
      ),
      'leyyo.cache.aside.not-async',
    );
  });
});

describe('keys from the call context', () => {
  test('[cache-t43] callers of two tenants never share a value; a call without a tenant has its own', async () => {
    await open();
    const service = new PriceService();
    assert.equal(await asTenant('acme', () => service.price('sku-1')), 'acme-sku-1');
    assert.equal(await asTenant('globex', () => service.price('sku-1')), 'globex-sku-1');
    assert.equal(await asTenant('acme', () => service.price('sku-1')), 'acme-sku-1');
    assert.equal(await asTenant(undefined, () => service.price('sku-1')), 'undefined-sku-1');
    assert.deepEqual(service.calls, ['acme:sku-1', 'globex:sku-1', 'undefined:sku-1']);
  });

  test("[cache-t44] @CacheEvict drops the entry of the caller's tenant only", async () => {
    await open();
    const service = new PriceService();
    await asTenant('acme', () => service.price('sku-1'));
    await asTenant('globex', () => service.price('sku-1'));
    await asTenant('acme', () => service.setPrice('sku-1'));
    await asTenant('acme', () => service.price('sku-1'));
    await asTenant('globex', () => service.price('sku-1'));
    assert.deepEqual(service.calls, ['acme:sku-1', 'globex:sku-1', 'set:sku-1', 'acme:sku-1']);
  });

  test('[cache-t45] a field marked pii goes into the key as a hash, never as it is', async () => {
    const memory = await open();
    const service = new PriceService();
    await asTenant('acme', () => service.profile('u-1'), 'ada@example.com');
    await asTenant('acme', () => service.profile('u-1'), 'ada@example.com');
    assert.deepEqual(service.calls, ['u-1']);
    const keys = decodeURIComponent([...memory.native.entries.keys()].join(' '));
    assert.equal(keys.includes('ada'), false);
    assert.match(keys, /u-1\|#[0-9a-f]{32}/);
  });

  test('[cache-t235] without cacheableDefaults a method without context shares its values across tenants', async () => {
    await open();
    const service = new CatalogService();
    assert.equal(await asTenant('acme', () => service.item('sku-1')), 'acme-sku-1');
    assert.equal(await asTenant('globex', () => service.item('sku-1')), 'acme-sku-1');
    assert.deepEqual(service.calls, ['acme:sku-1']);
  });

  test('[cache-t236] cacheableDefaults.context keys a method without context by the tenant, its eviction too', async () => {
    await open();
    cacheableDefaults.context([tenant.tokens.id]);
    const service = new CatalogService();
    assert.equal(await asTenant('acme', () => service.item('sku-1')), 'acme-sku-1');
    assert.equal(await asTenant('globex', () => service.item('sku-1')), 'globex-sku-1');
    await asTenant('acme', () => service.setItem('sku-1'));
    assert.equal(await asTenant('acme', () => service.item('sku-1')), 'acme-sku-1');
    assert.equal(await asTenant('globex', () => service.item('sku-1')), 'globex-sku-1');
    assert.deepEqual(service.calls, ['acme:sku-1', 'globex:sku-1', 'set:sku-1', 'acme:sku-1']);
  });

  test('[cache-t237] context: [] shares the values across tenants also under cacheableDefaults; a method keeps its own context', async () => {
    await open();
    cacheableDefaults.context([tenant.tokens.email]);
    const catalog = new CatalogService();
    assert.equal(await asTenant('acme', () => catalog.currencies('eu')), 'eu-list');
    assert.equal(await asTenant('globex', () => catalog.currencies('eu')), 'eu-list');
    assert.deepEqual(catalog.calls, ['acme:eu']);
    const prices = new PriceService();
    assert.equal(await asTenant('acme', () => prices.price('sku-1'), 'a@x.example'), 'acme-sku-1');
    assert.equal(await asTenant('acme', () => prices.price('sku-1'), 'b@x.example'), 'acme-sku-1');
    assert.deepEqual(prices.calls, ['acme:sku-1']);
  });

  test('[cache-t238] cacheableDefaults.context after the first call of a @Cacheable is a developer error', async () => {
    await open();
    await asTenant('acme', () => new CatalogService().item('sku-1'));
    assert.throws(
      () => {
        cacheableDefaults.context([tenant.tokens.id]);
      },
      {
        name: 'DeveloperError',
        message: 'cacheableDefaults.context(...) is set after a @Cacheable was called',
      },
    );
  });
});
