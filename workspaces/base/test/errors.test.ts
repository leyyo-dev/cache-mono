import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, errorTexts } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  cache,
  CacheConflictError,
  CacheQuotaError,
  CacheServerError,
  CacheTimeoutError,
  CacheUnavailableError,
  type CacheErrorClass,
} from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
});

/** A reply of a server, as a library gives it: an error with the words of the server. */
const replyOf = (message: string): Error => Object.assign(new Error(message), { isReply: true });

/** Whether an error is a reply made by `replyOf`. */
const isReply = (e: unknown): e is Error =>
  e instanceof Error && (e as { isReply?: unknown }).isReply === true;

/**
 * An optional memory cache whose reads fail with `failure`; with `classOf` it maps the errors of
 * its "library" like a driver does (`errorClassOf`).
 */
async function failingOf(
  name: string,
  failure: Error,
  classOf?: (e: unknown) => CacheErrorClass | undefined,
): Promise<CacheMemory> {
  config.load({ sources: [testTool.source()] });
  const memory = CacheMemory.create(name).configure({ prefix: 't' }).optional().attach();
  await connections.open({
    area: 'cache',
    name,
    open: () => memory.connect(),
    probe: () => memory.ping(),
    unavailable: () => new CacheUnavailableError({ connection: name, op: 'down' }),
  });
  Object.assign(memory as unknown as Record<string, unknown>, {
    readOne: () => Promise.reject(failure),
    ...(classOf === undefined ? {} : { errorClassOf: classOf }),
  });
  return memory;
}

/** The class of a reply: `OOM` is a limit, any other reply a refused command. */
const replyClassOf = (e: unknown): CacheErrorClass | undefined =>
  isReply(e) ? (e.message.startsWith('OOM') ? CacheQuotaError : CacheServerError) : undefined;

describe('errors of the server', () => {
  test('[cache-t65] a limit of the server is CacheQuotaError and leaves the connection up', async () => {
    const memory = await failingOf('full', replyOf('OOM command not allowed'), replyClassOf);
    const error = await testTool.rejectionOf(() => memory.get('a'));
    assert.ok(error instanceof CacheQuotaError);
    testMatch.like(error.params, { connection: 'full', op: 'get' });
    assert.equal(connections.find('cache', 'full')?.isUp, true);
  });

  test('[cache-t66] another reply of the server is CacheServerError and leaves the connection up', async () => {
    const memory = await failingOf('wrong', replyOf('WRONGTYPE Operation'), replyClassOf);
    await assert.rejects(memory.get('a'), CacheServerError);
    assert.equal(connections.find('cache', 'wrong')?.isUp, true);
  });

  test('[cache-t67] a failure the driver does not map is CacheUnavailableError and marks the connection down', async () => {
    const memory = await failingOf('lost', new Error('socket closed'), replyClassOf);
    await assert.rejects(memory.get('a'), CacheUnavailableError);
    assert.equal(connections.find('cache', 'lost')?.isUp, false);
  });

  test('[cache-t68] a driver without errorClassOf leaves every failure to CacheUnavailableError', async () => {
    const memory = await failingOf('plain', replyOf('OOM command not allowed'));
    await assert.rejects(memory.get('a'), CacheUnavailableError);
    assert.equal(connections.find('cache', 'plain')?.isUp, false);
  });
});

describe('the answer of an error', () => {
  test('[cache-t230] a failed read answers a caller with no connection or driver, while the service reads them', async () => {
    const memory = await failingOf('sessions', replyOf('OOM command not allowed'), replyClassOf);
    const error = await testTool.rejectionOf(() => memory.get('a'));
    assert.ok(error instanceof CacheQuotaError);
    testMatch.like(error.params, { connection: 'sessions', driver: memory.tech, op: 'get' });
    assert.ok(error.message.includes('sessions'));
    const json = error.toPublicJSON();
    assert.deepEqual(json.params, { op: 'get' });
    assert.equal(json.message, 'Cache refused the command: a limit was reached (get)');
    assert.equal(errorTexts.localize(error), json.message);
  });

  test('[cache-t231] every error class of the package keeps the connection and the driver out of an answer', () => {
    const params = { connection: 'main', driver: 'redis', op: 'set', timeoutMs: 50, attempts: 3 };
    for (const cls of [
      CacheConflictError,
      CacheQuotaError,
      CacheServerError,
      CacheTimeoutError,
      CacheUnavailableError,
    ]) {
      const error = new cls(params);
      assert.deepEqual(
        error.toPublicJSON().params,
        { op: 'set', timeoutMs: 50, attempts: 3 },
        cls.name,
      );
      assert.equal(error.params['connection'], 'main', cls.name);
      assert.equal(error.params['driver'], 'redis', cls.name);
    }
  });
});
