import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
import { CACHE_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The cache server refused a command because a limit was reached: out of memory (`OOM`), busy with
 * a script (`BUSY`), still loading its data (`LOADING`), a value larger than it takes (429,
 * `dsr.10.2`). The server was reached, so the connection stays up; retrying later may help.
 * Callers that use the cache only to save reads (cache-aside) treat it like `CacheUnavailableError`
 * and go on with the store.
 */
@ErrorDef(FQN, {
  message: 'Cache {{connection}} refused the command: a limit was reached ({{op}})',
  internalParams: CACHE_INTERNAL_PARAMS,
})
export class CacheQuotaError extends TooManyRequestsError {}
