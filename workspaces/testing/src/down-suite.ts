import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { CacheUnavailableError, type CacheBase } from '@leyyo/cache';

/**
 * Builds a connection, not opened, to a server that refuses connections (a port nobody listens
 * on, `127.0.0.1:1`), under the given connection name.
 */
export type CacheDownSuiteFactory = (name: string) => CacheBase | Promise<CacheBase>;

/** The suites set up in this process, so their connection names differ. */
let suiteCount = 0;

/**
 * What every cache driver must do when its server cannot be reached, with no server needed:
 * `cacheDownSuite(3, (name) => CacheRedis.create(name).configure({ url: 'redis://127.0.0.1:1', prefix: 't' }).attach())`.
 * The lifecycle calls (`connect`, `ping`) fail with the same `CacheUnavailableError` as a command,
 * never with an error of the driver's library, and `close` still ends cleanly. The suite builds a
 * connection for each test; the caller resets the pool (`cache.$testReset()`) after each.
 */
export function cacheDownSuite(_file: number, create: CacheDownSuiteFactory): void {
  const base = `down-${String(process.pid)}-${String(++suiteCount)}`;
  let count = 0;
  const next = (): CacheBase | Promise<CacheBase> => create(`${base}-${String(++count)}`);

  describe(`unreachable server`, () => {
    test(`[cache-t208] connect on an unreachable server fails with CacheUnavailableError, not with an error of the library`, async () => {
      const cache = await next();
      const error = await testTool.rejectionOf(() => cache.connect());
      assert.ok(error instanceof CacheUnavailableError, String(error));
      assert.equal(error.params['connection'], cache.name);
      assert.equal(error.params['op'], 'connect');
      assert.equal(cache.isConnected, false);
      await cache.close();
    });

    test(`[cache-t209] a second connect tries again and fails the same way`, async () => {
      const cache = await next();
      await assert.rejects(cache.connect(), CacheUnavailableError);
      await assert.rejects(cache.connect(), CacheUnavailableError);
      await cache.close();
    });

    test(`[cache-t210] ping and a command on an unreachable server fail with CacheUnavailableError`, async () => {
      const cache = await next();
      await assert.rejects(cache.ping(), CacheUnavailableError);
      await assert.rejects(cache.get('a'), CacheUnavailableError);
      await cache.close();
    });

    test(`[cache-t211] close after a failed connect ends cleanly, twice`, async () => {
      const cache = await next();
      await assert.rejects(cache.connect(), CacheUnavailableError);
      await assert.doesNotReject(cache.close());
      await assert.doesNotReject(cache.close());
      assert.equal(cache.isConnected, false);
    });
  });
}
