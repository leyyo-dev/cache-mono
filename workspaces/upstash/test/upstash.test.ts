import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { config, envSource } from '@leyyo/core';
import { CacheServerError } from '@leyyo/cache';
import { cacheSuite } from '@leyyo/cache-testing';
import { CacheUpstash, CacheUpstashConfig } from '@leyyo/cache-upstash';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real database, or the REST emulator ly-upstash over ly-redis, when
// CACHE_UPSTASH_URL is set; skipped otherwise.
const isSet = testTool.envOf('CACHE_UPSTASH')['url'] !== undefined;

/** The options of the connection: its config, read from the environment, with the prefix. */
const optionsOf = (prefix: string) => {
  const { url, token } = config.get(CacheUpstashConfig);
  return { url, token, prefix };
};

describe.skipIf(!isSet)('upstash', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-upstash',
    target: 'Upstash Redis REST emulator over Redis 8 (hiett/serverless-redis-http:latest)',
    kind: 'emulator',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  cacheSuite(2, (prefix) => CacheUpstash.create(prefix).configure(optionsOf(prefix)).attach());
});

describe.skipIf(!isSet)('upstash only', () => {
  vitestKit.useRealRun({
    package: '@leyyo/cache-upstash',
    target: 'Upstash Redis REST emulator over Redis 8 (hiett/serverless-redis-http:latest)',
    kind: 'emulator',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  const prefix = `up-${String(process.pid)}-${String(Date.now())}`;
  let up: CacheUpstash;

  beforeAll(async () => {
    up = CacheUpstash.create('only').configure(optionsOf(prefix)).attach();
    await up.connect();
  });

  afterAll(async () => {
    await up.close();
  });

  test('[cache-t203] a refused token fails the connect with the reply of the server', async () => {
    const wrong = CacheUpstash.create('wrong-token')
      .configure({ ...optionsOf(prefix), token: 'not-the-token' })
      .attach();
    // The connect is mapped like a command: the reply of the server is a CacheServerError, and
    // what the server said stays in its "Caused by" section.
    const error = await testTool.rejectionOf(() => wrong.connect());
    assert.ok(error instanceof CacheServerError, String(error));
    assert.match(error.stack ?? '', /Invalid token|WRONGPASS|Unauthorized/i);
    assert.equal(wrong.isConnected, false);
  });
});
