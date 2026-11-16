import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/**
 * The operation of a request, as measured: `get` (`get`, `members`), `get-many` (`getMany`),
 * `set` (`set`, `setMany`, `setIfNewer`, `addToSet`) and `delete` (`delete`, `retire`).
 */
export type CacheOp = 'get' | 'get-many' | 'set' | 'delete';

/** How a request ended: `hit` or `miss` for reads, `ok` for writes, `error` for a failure. */
export type CacheResult = 'hit' | 'miss' | 'ok' | 'error';

/**
 * The Prometheus metrics of the cache connections, created through `metricFactory` of
 * `@leyyo/core` at their first use. Nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface CacheMetrics {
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
  /** Only for tests: forgets the metrics, so they are created again at their next use. */
  $testReset(): void;
}

class CacheMetricsImpl implements CacheMetrics {
  private _requests: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  /** Creates the metrics through `metricFactory` of `@leyyo/core` at their first use. */
  private _create(): void {
    if (this._requests !== undefined) {
      return;
    }
    this._requests = metricFactory.createCounter({
      name: 'cache_requests_total',
      help: 'Requests to a cache connection, by operation and result',
      labelNames: ['connection', 'op', 'result'],
    });
    this._duration = metricFactory.createHistogram({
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
    this._create();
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
