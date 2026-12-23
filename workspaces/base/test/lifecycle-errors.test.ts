import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  cache,
  CacheServerError,
  CacheSetup,
  CacheTimeoutError,
  CacheUnavailableError,
  type CacheErrorClass,
} from '@leyyo/cache';
import { CacheMemory, type CacheMemoryOptions } from '@leyyo/cache/testing';

/** An error of a driver's library; `kind` says when it stands for a reply or a timeout. */
type LibraryError = Error & { kind?: 'reply' | 'timeout' };

/** What a driver's library throws: a native error, never one of the platform. */
const libraryError = (message: string, kind?: 'reply' | 'timeout'): LibraryError =>
  Object.assign(new Error(message), kind === undefined ? {} : { kind });

const kindOf = (e: unknown): string | undefined =>
  e instanceof Error ? (e as LibraryError).kind : undefined;

/** A memory cache whose open and shut fail with what its "library" throws. */
class RawMemory extends CacheMemory {
  openError: Error | undefined;
  shutError: Error | undefined;
  /** Holds the open until it is aborted, then fails with the reason of the abort. */
  waitsForAbort = false;

  static raw(name: string): CacheSetup<RawMemory, CacheMemoryOptions> {
    return new CacheSetup<RawMemory, CacheMemoryOptions>(
      name,
      (settings, n) => new RawMemory(n, settings),
      undefined,
    );
  }

  protected override readonly canAbortOpen = true;

  protected override async open(signal?: AbortSignal): Promise<void> {
    if (this.waitsForAbort) {
      await new Promise<never>((_, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason as Error);
        });
      });
    }
    if (this.openError !== undefined) {
      throw this.openError;
    }
    return super.open();
  }

  protected override async shut(): Promise<void> {
    await super.shut();
    if (this.shutError !== undefined) {
      throw this.shutError;
    }
  }

  protected override errorClassOf(e: unknown): CacheErrorClass | undefined {
    return kindOf(e) === 'reply' ? CacheServerError : undefined;
  }

  protected override isCommandTimeout(e: unknown): boolean {
    return kindOf(e) === 'timeout' || super.isCommandTimeout(e);
  }
}

const rawOf = (name: string): RawMemory => RawMemory.raw(name).configure({ prefix: 't' }).attach();

afterEach(() => {
  cache.$testReset();
  config.$testReset();
});

describe('errors of the lifecycle calls', () => {
  test('[cache-t212] connect maps what the library throws like a command: unavailable, the reply of the server, the timeout', async () => {
    const memory = rawOf('raw-open');
    const closed = libraryError('Connection is closed.');
    memory.openError = closed;
    const error = await testTool.rejectionOf(() => memory.connect());
    assert.ok(error instanceof CacheUnavailableError);
    testMatch.like(error.params, { connection: 'raw-open', op: 'connect' });
    // The library's error stays readable in the logs, as a "Caused by" section.
    assert.match(error.stack ?? '', /Connection is closed\./);

    memory.openError = libraryError('WRONGPASS', 'reply');
    await assert.rejects(memory.connect(), CacheServerError);
    memory.openError = libraryError('connect timed out', 'timeout');
    await assert.rejects(memory.connect(), CacheTimeoutError);

    memory.openError = undefined;
    await memory.connect();
    assert.equal(memory.isConnected, true);
    await memory.close();
  });

  test('[cache-t213] connect leaves an error of the platform as it is', async () => {
    const memory = rawOf('own-open');
    const own = new DeveloperError('leyyo.cache.test-own', 'A developer error of the open');
    memory.openError = own;
    assert.equal(await testTool.rejectionOf(() => memory.connect()), own);
  });

  test('[cache-t214] an aborted connect ends with the reason of its abort, not a mapped error', async () => {
    const memory = rawOf('aborted-open');
    memory.waitsForAbort = true;
    const controller = new AbortController();
    const connecting = testTool.rejectionOf(memory.connect(controller.signal));
    const reason = libraryError('the caller gave up');
    controller.abort(reason);
    assert.equal(await connecting, reason);
  });

  test('[cache-t215] close maps what the library throws while shutting, and the connection is closed', async () => {
    const memory = rawOf('raw-shut');
    await memory.connect();
    const broken = libraryError('socket hang up');
    memory.shutError = broken;
    const error = await testTool.rejectionOf(() => memory.close());
    assert.ok(error instanceof CacheUnavailableError);
    testMatch.like(error.params, { connection: 'raw-shut', op: 'close' });
    assert.match(error.stack ?? '', /socket hang up/);
    assert.equal(memory.isConnected, false);
  });
});
