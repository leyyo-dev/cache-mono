import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  CACHE_DEFAULT_COMMAND_TIMEOUT_MS,
  cache,
  CacheTimeoutError,
  CacheUnavailableError,
} from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';

afterEach(() => {
  connections.$testReset();
  cache.$testReset();
  config.$testReset();
});

/** A memory cache whose server never answers a read, like one lost without a reset. */
async function lostOf(name: string, commandTimeoutMs?: number): Promise<CacheMemory> {
  const memory = CacheMemory.create(name)
    .configure({ prefix: 't', ...(commandTimeoutMs === undefined ? {} : { commandTimeoutMs }) })
    .optional()
    .attach();
  await connections.open({
    area: 'cache',
    name,
    open: () => memory.connect(),
    probe: () => memory.ping(),
    unavailable: () => new CacheUnavailableError({ cache: name, op: 'down' }),
  });
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  Object.assign(memory as unknown as Record<string, unknown>, { readOne: never, sendPing: never });
  return memory;
}

describe('[9.1] command timeout', () => {
  test('[9.1.1] the default is 2 seconds', () => {
    assert.equal(CACHE_DEFAULT_COMMAND_TIMEOUT_MS, 2000);
  });

  test('[9.1.2] a command without an answer fails with CacheTimeoutError and leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = await lostOf('slow', 50);
    const error = await testTool.rejectionOf(() => memory.get('a'));
    assert.ok(error instanceof CacheTimeoutError);
    testMatch.like(error.params, { cache: 'slow', op: 'get' });
    assert.equal(connections.find('cache', 'slow')?.isUp, true);
  });

  test('[9.1.3] the ping is bounded the same way', async () => {
    config.load({ sources: [testTool.source()] });
    const memory = await lostOf('ping', 50);
    await assert.rejects(memory.ping(), CacheTimeoutError);
  });
});
