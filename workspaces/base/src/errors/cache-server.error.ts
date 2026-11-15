import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * The cache server answered a command with an error that is not a limit: a key of another type
 * (`WRONGTYPE`), a replica that takes no writes (`READONLY`), a failed snapshot (`MISCONF`), a
 * refused command. The server was reached, so the connection stays up (`dsr.10.1`).
 */
@ErrorDef({
  message: 'Cache {{cache}} refused the command ({{op}})',
  fqn: 'leyyo.cache.CacheServerError',
})
export class CacheServerError extends BaseError {}
