import { ConflictError, ErrorDef } from '@leyyo/core';

/**
 * A write kept losing to other writers of the same key (409, `dsr.10.2`): Memcached's
 * read-check-write gave up after its attempts. The connection stays up.
 */
@ErrorDef({
  message: 'Cache {{cache}} could not write a key that other writers kept changing ({{op}})',
  fqn: 'leyyo.cache.CacheConflictError',
})
export class CacheConflictError extends ConflictError {}
