import { beforeAll, describe } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { cacheSuite } from '@leyyo/cache/testing';
import { CacheRedis, CacheRedisConfig } from '@leyyo/cache-redis';

// Runs against a real server when CACHE_REDIS_URL is set (e.g. the local docker server); skipped
// otherwise.
const isSet = process.env['CACHE_REDIS_URL'] !== undefined;

/** The options of the connection: its config, read from the environment, with the prefix. */
const optionsOf = (prefix: string) => ({ url: config.get(CacheRedisConfig).url, prefix });

describe.skipIf(!isSet)('[2] redis', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  cacheSuite(2, (prefix) => CacheRedis.create(prefix).configure(optionsOf(prefix)).attach());
});
