import type * as Ioredis from 'ioredis';

/**
 * The module of `ioredis`, loaded on its first use (when a connection opens): an application whose
 * connection never opens never loads it.
 */
interface IoredisLibrary {
  /** `ioredis`, loaded once; concurrent calls share the load. */
  load(): Promise<typeof Ioredis>;
}

class IoredisLibraryImpl implements IoredisLibrary {
  private _module: Promise<typeof Ioredis> | undefined;

  load(): Promise<typeof Ioredis> {
    this._module ??= import('ioredis');
    return this._module;
  }
}

/** The module of `ioredis`, loaded on its first use. */
export const ioredisLibrary: IoredisLibrary = new IoredisLibraryImpl();
