import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * A write kept losing to other writers of the same key (409, `dsr.10.2`): Memcached's
 * read-check-write gave up after its attempts. The connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Cache {{connection}} could not write a key that other writers kept changing ({{op}})',
})
export class CacheConflictError extends ConflictError {}
