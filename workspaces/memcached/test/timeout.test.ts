import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, ServiceUnavailableError } from '@leyyo/core';
import { cache, CacheTimeoutError, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemcached, CacheMemcachedConfig } from '@leyyo/cache-memcached';

/**
 * A Memcached server on 127.0.0.1 that answers `version` and every `get` as a miss until
 * `lose()`: the sockets open by then get no answer any more (a server lost without a reset).
 */
class LostMemcached {
  private readonly _lost = new Set<Socket>();
  private readonly _sockets = new Set<Socket>();
  silent = false;
  readonly server: Server = createServer((socket) => {
    this._sockets.add(socket);
    socket.on('close', () => {
      this._sockets.delete(socket);
      this._lost.delete(socket);
    });
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      if (this.silent || this._lost.has(socket)) {
        return;
      }
      for (const line of data.toString('latin1').split('\r\n')) {
        if (line.startsWith('version')) {
          socket.write('VERSION 1.6.0\r\n');
        } else if (line.startsWith('get') || line.startsWith('gets')) {
          socket.write('END\r\n');
        }
      }
    });
  });

  get activeConnections(): number {
    return this._sockets.size;
  }

  get address(): string {
    const address = this.server.address();
    return `127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
  }

  lose(): void {
    for (const socket of this._sockets) {
      this._lost.add(socket);
    }
  }

  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) =>
      this.server.close(() => {
        resolve();
      }),
    );
    for (const socket of this._sockets) {
      socket.destroy();
    }
    await closed;
  }
}

const servers: LostMemcached[] = [];

async function serverOf(): Promise<LostMemcached> {
  const fake = new LostMemcached();
  await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  servers.push(fake);
  return fake;
}

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  await Promise.all(servers.splice(0).map((s) => s.stop()));
  cache.$testReset();
  config.$testReset();
});

describe('command timeout', () => {
  test('[cache-t119] CACHE_MEMCACHED_COMMAND_TIMEOUT_MS is 2000 by default and read from the config', () => {
    config.load({ sources: [testTool.source({ CACHE_MEMCACHED_SERVER: '127.0.0.1:1' })] });
    assert.equal(config.get(CacheMemcachedConfig).commandTimeoutMs, 2000);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          CACHE_MEMCACHED_SERVER: '127.0.0.1:1',
          CACHE_MEMCACHED_COMMAND_TIMEOUT_MS: '150',
        }),
      ],
    });
    assert.equal(config.get(CacheMemcachedConfig).commandTimeoutMs, 150);
  });

  test('[cache-t120] a command on a lost server fails in time with CacheTimeoutError, not unavailable', async () => {
    const server = await serverOf();
    const memcached = CacheMemcached.create('lost')
      .configure({ server: server.address, prefix: 't', commandTimeoutMs: 200 })
      .attach();
    await memcached.connect();
    assert.equal(await memcached.get('a'), undefined);
    server.lose();
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(() => memcached.get('a'));
    assert.ok(error instanceof CacheTimeoutError);
    assert.ok(!(error instanceof ServiceUnavailableError));
    assert.ok(Date.now() - startedAt < 1500);
  });
});

test('[cache-t190] close disconnects a stalled Memcached version probe', async () => {
  const server = await serverOf();
  server.silent = true;
  const memcached = CacheMemcached.create('stalled-version')
    .configure({ server: server.address, commandTimeoutMs: 0 })
    .attach();
  const connecting = memcached.connect().catch((e: unknown) => e);
  await vi.waitFor(() => {
    assert.equal(server.activeConnections, 1);
  });
  await memcached.close(40);
  await vi.waitFor(
    () => {
      assert.equal(server.activeConnections, 0);
    },
    { timeout: 500 },
  );
  assert.ok((await connecting) instanceof CacheUnavailableError);
});
