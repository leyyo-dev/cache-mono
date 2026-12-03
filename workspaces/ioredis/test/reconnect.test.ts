import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { cache } from '@leyyo/cache';
import { CacheIoredis } from '@leyyo/cache-ioredis';
import { LostServer } from './lost-server.ts';

const servers: LostServer[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  await Promise.all(servers.splice(0).map((s) => s.stop()));
  cache.$testReset();
});

/** Waits until `isDone` holds, at most 5 seconds. */
const until = async (isDone: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 100 && !isDone(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe('a lost connection', () => {
  test('[cache-t182] a lost connection is logged once and once when it is back, never per failed try or per command', async () => {
    const first = await LostServer.start();
    servers.push(first);
    const connection = CacheIoredis.create('lost')
      .configure({ url: first.url, prefix: 't' })
      .attach();
    await connection.connect();
    const port = first.port;
    let failedTries = 0;
    (connection.native as unknown as { on(event: 'error', listener: () => void): void }).on(
      'error',
      () => {
        failedTries += 1;
      },
    );
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const count = (spy: typeof warned, text: string): number =>
      spy.mock.calls.filter((c) => String(c[0]).includes(text)).length;
    await first.stop();
    // The tries of the reconnect fail while no server listens; so do the commands.
    for (let index = 0; index < 3; index++) {
      await assert.rejects(connection.get('a'));
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(connection.isConnected, false);
    assert.ok(failedTries > 1, String(failedTries));
    assert.equal(count(warned, 'cache connection lost'), 1);
    servers.push(await LostServer.start({ port }));
    await until(() => connection.isConnected);
    assert.equal(connection.isConnected, true);
    assert.equal(count(logged, 'cache connection is back'), 1);
    assert.equal(count(warned, 'cache connection lost'), 1);
  });
});
