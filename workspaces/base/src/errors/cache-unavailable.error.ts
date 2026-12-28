import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
import { CACHE_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The cache could not be reached or failed to answer. Callers that use the cache only to save
 * reads (cache-aside) catch it and go on with the store.
 */
@ErrorDef(FQN, {
  message: 'Cache {{connection}} is unavailable ({{op}})',
  internalParams: CACHE_INTERNAL_PARAMS,
})
export class CacheUnavailableError extends ServiceUnavailableError {}
