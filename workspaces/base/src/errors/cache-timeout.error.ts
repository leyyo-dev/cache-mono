import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/**
 * One command of the cache did not answer within `commandTimeoutMs` (504). The connection stays up:
 * a slow command never marks it down. Callers that use the cache only to save reads (cache-aside)
 * treat it like `CacheUnavailableError` and go on with the store.
 */
@ErrorDef({
  message: 'Cache {{cache}} did not answer in {{timeoutMs}} ms ({{op}})',
  fqn: 'leyyo.cache.CacheTimeoutError',
})
export class CacheTimeoutError extends GatewayTimeoutError {}
