import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * The cache could not be reached or failed to answer. Callers that use the cache only to save
 * reads (cache-aside) catch it and go on with the store.
 */
@ErrorDef({
  message: 'Cache {{cache}} is unavailable ({{op}})',
  fqn: 'leyyo.cache.CacheUnavailableError',
})
export class CacheUnavailableError extends ServiceUnavailableError {}
