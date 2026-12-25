import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { cache, CacheServerError } from '@leyyo/cache';
import { CacheUpstash } from '@leyyo/cache-upstash';

let stop: (() => Promise<unknown>) | undefined;

afterEach(async () => {
  await Promise.all(cache.list().map((c) => c.close().catch(() => undefined)));
  cache.$testReset();
  await stop?.();
  stop = undefined;
});

/** An open connection to an endpoint that takes the PING and answers the rest as told. */
async function open(status: number, body: string): Promise<CacheUpstash> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => {
        const isPing = /ping/i.test(Buffer.concat(chunks).toString());
        response.writeHead(isPing ? 200 : status, { 'content-type': 'application/json' });
        response.end(isPing ? '[{"result":"PONG"}]' : body);
      });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  stop = async () => {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  };
  const { port } = server.address() as AddressInfo;
  const db = CacheUpstash.create()
    .configure({ url: `http://127.0.0.1:${String(port)}`, token: 't', prefix: 't' })
    .attach();
  await db.connect();
  return db;
}

describe('what an error of Upstash tells', () => {
  test('[cache-t232] the reply stays as the cause, without the command the library adds: its keys and values are personal data', async () => {
    const db = await open(502, '{"error":"Bad Gateway"}');
    const failures = [
      await testTool.rejectionOf(() => db.set('user:42', '{"email":"ali@example.com"}', 60)),
      await testTool.rejectionOf(() =>
        db.setIfAbsent('user:42', '{"email":"ali@example.com"}', 60),
      ),
    ];
    for (const error of failures) {
      assert.ok(error instanceof CacheServerError);
      const text = inspect(error, { depth: 10 });
      assert.match(text, /Bad Gateway/);
      assert.doesNotMatch(text, /ali@example\.com|user:42/);
    }
  });

  test('[cache-t233] a body that is no JSON is not quoted either', async () => {
    const db = await open(200, '[{"result":"ali@example.com');
    const error = await testTool.rejectionOf(() => db.get('user:42'));
    const text = inspect(error, { depth: 10 });
    assert.match(text, /Unable to parse response body/);
    assert.doesNotMatch(text, /ali@example/);
  });
});
