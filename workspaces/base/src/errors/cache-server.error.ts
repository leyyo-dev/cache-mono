import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
import { CACHE_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The cache server answered a command with an error that is not a limit: a key of another type
 * (`WRONGTYPE`), a replica that takes no writes (`READONLY`), a failed snapshot (`MISCONF`), a
 * refused command. The server was reached, so the connection stays up (`dsr.10.1`).
 */
@ErrorDef(FQN, {
  message: 'Cache {{connection}} refused the command ({{op}})',
  internalParams: CACHE_INTERNAL_PARAMS,
})
export class CacheServerError extends BaseError {}
