import { afterEach, describe, expect, it } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CACHE_MEMCACHED_CONFIG, CacheMemcached } from '@leyyo/cache-memcached';

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('[3.1] setup without a server', () => {
  it('[3.1.1] the client does not exist before connecting', () => {
    const mc = CacheMemcached.create('early')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .attach();
    expect(mc.isConnected).toBe(false);
    expect(() => mc.native).toThrow(DeveloperError);
  });

  it('[3.1.2] connecting with its config but without CACHE_MEMCACHED_SERVER is a config error', async () => {
    config.load({ sources: [testTool.source()] });
    const mc = CacheMemcached.create().configure(CACHE_MEMCACHED_CONFIG).attach();
    await expect(mc.connect()).rejects.toThrow(ConfigLoadError);
  });

  it('[3.1.3] closing a connection that never opened does nothing', async () => {
    const mc = CacheMemcached.create('idle')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .attach();
    await expect(mc.close()).resolves.toBeUndefined();
  });

  it('[3.1.4] a server that does not answer fails the connect and leaves no client', async () => {
    const mc = CacheMemcached.create('down')
      .configure({ server: '127.0.0.1:1', prefix: 't' })
      .native({ connectTimeout: 500, cmdTimeout: 500 })
      .attach();
    await expect(mc.connect()).rejects.toThrow();
    expect(mc.isConnected).toBe(false);
  });
});
