import { describe, expect, it } from 'vitest';
import { CacheTimeoutError, CacheTopologyItems, CacheUnavailableError } from '@leyyo/cache';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[4.1] en texts', () => {
  it('[4.1.1] every error class has a text', () => {
    const errors = texts['leyyo.cache.error'] ?? {};
    for (const cls of [CacheUnavailableError, CacheTimeoutError]) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
  });

  it('[4.1.2] every value of CacheTopology has a text', () => {
    const values = texts['leyyo.cache.CacheTopology'] ?? {};
    for (const value of CacheTopologyItems) {
      expect(values[value], value).toBeTypeOf('string');
    }
  });
});
