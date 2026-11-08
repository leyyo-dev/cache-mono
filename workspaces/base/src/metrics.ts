import { testResets } from '@leyyo/core';

/** A counter of `@leyyo/app-infra`, as far as the cache uses it. */
interface MetricCounter {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A histogram of `@leyyo/app-infra`, as far as the cache uses it. */
interface MetricHistogram {
  observe(labels: Readonly<Record<string, string>>, value: number): void;
}

/** The part of `metrics` of `@leyyo/app-infra` the cache needs. */
export interface MetricFactory {
  createCounter(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricCounter;
  createHistogram(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricHistogram;
}

/**
 * The operation of a request, as measured: `get` (`get`, `members`), `get-many` (`getMany`),
 * `set` (`set`, `setMany`, `setIfNewer`, `addToSet`) and `delete` (`delete`, `retire`).
 */
export type CacheOp = 'get' | 'get-many' | 'set' | 'delete';

/** How a request ended: `hit` or `miss` for reads, `ok` for writes, `error` for a failure. */
export type CacheResult = 'hit' | 'miss' | 'ok' | 'error';

/**
 * The Prometheus metrics of the cache connections. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface CacheMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: MetricFactory): void;
  /**
   * Counts a request by its results and observes how long it took. `results` holds how many to
   * count of each; `get-many` counts its keys as `hit` and `miss`, every other request one.
   */
  measured(
    connection: string,
    op: CacheOp,
    results: Readonly<Partial<Record<CacheResult, number>>>,
    seconds: number,
  ): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class CacheMetricsImpl implements CacheMetrics {
  private _requests: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  attach(factory: MetricFactory): void {
    if (this._requests !== undefined) {
      return;
    }
    this._requests = factory.createCounter({
      name: 'cache_requests_total',
      help: 'Requests to a cache connection, by operation and result',
      labelNames: ['connection', 'op', 'result'],
    });
    this._duration = factory.createHistogram({
      name: 'cache_operation_duration_seconds',
      help: 'How long a request to a cache connection took',
      labelNames: ['connection', 'op'],
    });
  }

  measured(
    connection: string,
    op: CacheOp,
    results: Readonly<Partial<Record<CacheResult, number>>>,
    seconds: number,
  ): void {
    for (const [result, count] of Object.entries(results)) {
      if (count > 0) {
        this._requests?.inc({ connection, op, result }, count);
      }
    }
    this._duration?.observe({ connection, op }, seconds);
  }

  $testReset(): void {
    this._requests = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the cache connections of the process. */
export const cacheMetrics: CacheMetrics = new CacheMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.cache.metrics', () => {
  cacheMetrics.$testReset();
});
