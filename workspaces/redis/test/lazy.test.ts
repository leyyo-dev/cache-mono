import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { CacheHost, cache } from '@leyyo/cache';
import * as driver from '@leyyo/cache-redis';
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

/** Whether node-redis was loaded, and how many clients it made (the probe of the server too). */
const library = vi.hoisted(() => ({ isLoaded: false, clients: 0 }));

// A stand-in of node-redis that tells when it is loaded; no server is needed.
vi.mock('redis', () => {
  library.isLoaded = true;
  const createClient = () => {
    library.clients += 1;
    let isOpen = false;
    return {
      get isOpen(): boolean {
        return isOpen;
      },
      get isReady(): boolean {
        return isOpen;
      },
      on: () => undefined,
      off: () => undefined,
      connect: () => {
        isOpen = true;
        return Promise.resolve();
      },
      ping: () => Promise.resolve('PONG'),
      info: () => Promise.resolve('cluster_enabled:0\r\n'),
      get: () => Promise.resolve(null),
      close: () => {
        isOpen = false;
        return Promise.resolve();
      },
      destroy: () => {
        isOpen = false;
      },
    };
  };
  // The error classes are left out: no command fails here.
  return { createClient, createCluster: createClient };
});

afterEach(async () => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('a Redis connection opened on its first command', () => {
  test('[cache-t158] node-redis loads only when the connection opens; CACHE_REDIS_EAGER is read from its config', async () => {
    config.load({ sources: [testTool.source({ CACHE_REDIS_URL: 'redis://127.0.0.1:6379' })] });
    const lazy = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    const host = new CacheHost();
    await host.connect();
    assert.equal(library.isLoaded, false);
    assert.equal(lazy.isConnected, false);
    assert.equal(await lazy.get('a'), undefined);
    assert.equal(library.isLoaded, true);
    // The probe of the server, then the client.
    assert.equal(library.clients, 2);
    assert.equal(lazy.isConnected, true);
    await host.close();
    connections.$testReset();
    cache.$testReset();
    config.$testReset();
    config.load({
      sources: [
        testTool.source({ CACHE_REDIS_URL: 'redis://127.0.0.1:6379', CACHE_REDIS_EAGER: 'true' }),
      ],
    });
    const eager = CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach();
    assert.equal(eager.$leyyo.isEager(), true);
    const again = new CacheHost();
    await again.connect();
    assert.equal(eager.isConnected, true);
    assert.equal(library.clients, 4);
    await again.close();
  });

  test('[cache-t176] the main entry re-exports nothing of node-redis', () => {
    const names = Object.keys(driver);
    for (const name of [
      'createClient',
      'createCluster',
      'ErrorReply',
      'SocketClosedUnexpectedlyError',
    ]) {
      assert.equal(names.includes(name), false, name);
    }
  });
});
