import { afterEach, describe, expect, it } from 'vitest';
import { Container, Injectable, packageGuard } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { attachHere } from './fixtures/attacher.ts';

afterEach(() => {
  cache.$testReset();
  packageGuard.$testReset('@test/attacher');
});

describe('[5.1] only the application attaches (prv.6.5, prv.6.6)', () => {
  it('[5.1.1] an attach while the container creates an instance is refused', () => {
    @Injectable()
    class Opener {
      readonly opened = MemoryCache.create('in-ctor').attach();
    }
    expect(() => new Container().get(Opener)).toThrow(
      expect.objectContaining({ code: 'leyyo.core.pool.attach-in-construction' }),
    );
  });

  it('[5.1.2] an attach from the code of another package is refused', () => {
    packageGuard.register(
      '@test/attacher',
      new URL('./fixtures/attacher.ts', import.meta.url).href,
    );
    expect(() => attachHere(MemoryCache.create('from-lib'))).toThrow(
      expect.objectContaining({ code: 'leyyo.core.pool.attach-from-package' }),
    );
  });
});
