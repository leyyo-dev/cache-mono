import { afterEach, describe, expect, it } from 'vitest';
import type { HookTransport } from '@leyyo/core';
import { cache, type SourceClosed, type SourceOpened } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A transport that keeps what it is sent. */
function fakeTransport(sent: { channel: string; data: object }[]): HookTransport {
  return {
    send: (channel, data) => {
      sent.push({ channel, data });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error('no request')),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
}

afterEach(() => {
  cache.$testReset();
});

describe('[8.1] hooks', () => {
  it('[8.1.1] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const closed: SourceClosed[] = [];
    const sent: { channel: string; data: object }[] = [];
    cache.hook({ opened: (e) => void opened.push(e), closed: (e) => void closed.push(e) });
    cache.hook(fakeTransport(sent));
    const item = CacheMemory.create('reports').configure({ prefix: 'app' }).attach();
    await item.connect();
    await item.connect();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      area: 'cache',
      tech: 'memory',
      name: 'reports',
      given: 'options',
      omitted: [],
      hasNative: false,
    });
    expect(opened[0]?.driver).toMatch(/CacheMemory$/);
    expect(opened[0]?.sharedWith).toBeUndefined();
    expect(Date.parse(opened[0]?.openedAt ?? '')).not.toBeNaN();
    await item.close();
    await item.close();
    await settle();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ area: 'cache', tech: 'memory', name: 'reports' });
    expect(closed[0]?.openMs).toBeGreaterThanOrEqual(0);
    expect(sent.map((i) => i.channel)).toEqual(['cache.opened', 'cache.closed']);
    expect(sent[0]?.data).toEqual(opened[0]);
  });

  it('[8.1.2] without a hook nothing is built', async () => {
    const item = CacheMemory.create().configure({ prefix: 'app' }).attach();
    let read = 0;
    Object.defineProperty(item, 'tech', {
      get: () => {
        read += 1;
        return 'memory';
      },
    });
    await item.connect();
    await item.close();
    await settle();
    expect(read).toBe(0);
  });

  it('[8.1.3] a failing hook fails neither connect nor close', async () => {
    const opened: SourceOpened[] = [];
    cache.hook({
      opened: () => Promise.reject(new Error('down')),
      closed: () => {
        throw new Error('sync');
      },
    });
    cache.hook({ opened: (e) => void opened.push(e) });
    const item = CacheMemory.create().configure({ prefix: 'app' }).attach();
    await expect(item.connect()).resolves.toBeUndefined();
    await expect(item.close()).resolves.toBeUndefined();
    await settle();
    expect(opened).toHaveLength(1);
  });
});
