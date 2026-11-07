import { beforeAll, describe } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { cacheSuite } from '@leyyo/cache/testing';
import { CacheIoredis, CacheIoredisConfig } from '@leyyo/cache-ioredis';

// Runs against a real server when CACHE_IOREDIS_URL is set (e.g. the local docker server); skipped
// otherwise.
const isSet = process.env['CACHE_IOREDIS_URL'] !== undefined;

/** The options of the connection: its config, read from the environment, with the prefix. */
const optionsOf = (prefix: string) => ({ url: config.get(CacheIoredisConfig).url, prefix });

describe.skipIf(!isSet)('[2] ioredis', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  cacheSuite(2, (prefix) => CacheIoredis.create(prefix).configure(optionsOf(prefix)).attach());
});
