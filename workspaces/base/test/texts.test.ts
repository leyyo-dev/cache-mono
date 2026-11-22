import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  CacheConflictError,
  CacheQuotaError,
  CacheServerError,
  CacheTimeoutError,
  CacheTopologyItems,
  CacheUnavailableError,
} from '@leyyo/cache';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[cache-t78] every error class has a text', () => {
    const errors = texts['leyyo.cache.error'] ?? {};
    for (const cls of [
      CacheUnavailableError,
      CacheTimeoutError,
      CacheQuotaError,
      CacheConflictError,
      CacheServerError,
    ]) {
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
  });

  test('[cache-t79] every value of CacheTopology has a text', () => {
    const values = texts['leyyo.cache.CacheTopology'] ?? {};
    for (const value of CacheTopologyItems) {
      assert.equal(typeof values[value], 'string', value);
    }
  });
});
