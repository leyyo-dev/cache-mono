import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * One command of the cache did not answer within `commandTimeoutMs` (504). The connection stays up:
 * a slow command never marks it down. Callers that use the cache only to save reads (cache-aside)
 * treat it like `CacheUnavailableError` and go on with the store.
 */
@ErrorDef(FQN, {
  message: 'Cache {{connection}} did not answer in {{timeoutMs}} ms ({{op}})',
})
export class CacheTimeoutError extends GatewayTimeoutError {}
