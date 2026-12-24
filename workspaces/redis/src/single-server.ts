import { DeveloperError } from '@leyyo/core';
import { redisLibrary } from './redis-library.ts';
import type { CacheRedis, RedisClient } from './redis.ts';

/** Who needs a single server: the area and the connection, for the errors. */
export interface SingleServerUser {
  /** The area of the package: `search`, `vector`, `timeseries`, `pubsub`. */
  readonly area: string;
  /** The name of its connection. */
  readonly name: string;
}

/** What a Redis server is: one server, a node of a Redis Cluster, a proxy, or a Redis Sentinel. */
export type RedisServerKind = 'single' | 'cluster' | 'proxy' | 'sentinel';

/**
 * The check of the drivers that run on one Redis server only (the Redis drivers of search, vector,
 * timeseries and pubsub): Redis Query Engine, `TS.MRANGE` and pub/sub do not span the shards of
 * a Redis Cluster, and a proxy such as Twemproxy does not pass their commands. Checked twice: what
 * the setup says (`assertShareable`) and what the server answers when the connection opens
 * (`verify`), so neither the order of the starts nor a URL given without `.cluster()` hides it.
 */
export interface RedisSingleServer {
  /**
   * Refuses to share a cache connection whose setup says `.cluster()` or `.proxy()`.
   * @throws {DeveloperError} `leyyo.cache.redis.not-single-server`.
   */
  assertShareable(connection: CacheRedis, user: SingleServerUser): void;
  /**
   * Asks the server (`PING`, then `INFO cluster`): a server that answers the ping and refuses
   * INFO (an error, or a closed connection as Twemproxy does) is a proxy, one with
   * `cluster_enabled:1` a Redis Cluster, and a sentinel has no keys (`kindOf`); all are refused. A
   * failure of the ping is the network's and is rethrown as it is, so the connection is down, not wrong.
   * @throws {DeveloperError} `leyyo.cache.redis.not-single-server`.
   */
  verify(client: RedisClient, user: SingleServerUser): Promise<void>;
  /**
   * What the server of an open client is (`PING`, then `INFO cluster`): a server that answers the
   * ping and refuses INFO (an error, or a closed connection as Twemproxy does) is a proxy, one
   * with `cluster_enabled:1` a cluster node; one that says nothing of a cluster is asked for
   * `INFO server`, which tells a sentinel. A user whose ACL denies INFO gives `single`. A
   * failure of the ping is the network's and comes out as it is.
   */
  kindOf(client: RedisClient): Promise<RedisServerKind>;
  /**
   * The developer error for a driver that needs one server and got another kind.
   * @internal
   */
  errorOf(
    user: SingleServerUser,
    kind: Exclude<RedisServerKind, 'single'>,
    shared?: string,
  ): DeveloperError;
}

class RedisSingleServerImpl implements RedisSingleServer {
  assertShareable(connection: CacheRedis, user: SingleServerUser): void {
    if (connection.topology !== 'standalone') {
      throw this._error(
        user,
        connection.topology === 'cluster' ? 'cluster' : 'proxy',
        connection.name,
      );
    }
  }

  async verify(client: RedisClient, user: SingleServerUser): Promise<void> {
    const kind = await this.kindOf(client);
    if (kind !== 'single') {
      throw this.errorOf(user, kind);
    }
  }

  async kindOf(client: RedisClient): Promise<RedisServerKind> {
    // A failure here is the network's: the server is down, not wrong.
    await client.ping();
    let info: string;
    try {
      info = await client.info('cluster');
      if (!/^cluster_enabled:/m.test(info)) {
        const server = await client.info('server');
        return /^redis_mode:sentinel\s*$/m.test(server) ? 'sentinel' : 'single';
      }
    } catch (e) {
      // Loaded already: the client that asked was made with it.
      const { ErrorReply, SocketClosedUnexpectedlyError } = await redisLibrary.load();
      // A user whose ACL denies INFO cannot tell; the server is taken as one.
      if (e instanceof ErrorReply && e.message.startsWith('NOPERM')) {
        return 'single';
      }
      // A proxy refuses INFO: with an error (Envoy), or by closing the connection (Twemproxy),
      // which the PING just before tells apart from a lost network.
      if (e instanceof ErrorReply || e instanceof SocketClosedUnexpectedlyError) {
        return 'proxy';
      }
      throw e;
    }
    return /^cluster_enabled:1\s*$/m.test(info) ? 'cluster' : 'single';
  }

  errorOf(
    user: SingleServerUser,
    kind: Exclude<RedisServerKind, 'single'>,
    shared?: string,
  ): DeveloperError {
    return this._error(user, kind, shared);
  }

  private _error(
    user: SingleServerUser,
    kind: Exclude<RedisServerKind, 'single'>,
    shared?: string,
  ): DeveloperError {
    const what =
      kind === 'cluster'
        ? 'a Redis Cluster'
        : kind === 'proxy'
          ? 'a proxy, not a single Redis server'
          : 'a Redis Sentinel, not a Redis server';
    return new DeveloperError(
      'leyyo.cache.redis.not-single-server',
      `The ${user.area} connection "${user.name}" runs on ${what}${shared === undefined ? '' : ` (the cache connection "${shared}")`}`,
      {
        area: user.area,
        connection: user.name,
        topology: kind,
        ...(shared === undefined ? {} : { cache: shared }),
        hint: `The Redis driver of ${user.area} runs on one server: its commands do not span the shards of a Redis Cluster, a proxy does not pass them, and a sentinel keeps no data. It does not follow a failover of Redis Sentinel.`,
        fix:
          shared === undefined
            ? `Point the ${user.area} connection "${user.name}" at a single Redis server, not at a cluster node, a proxy or a sentinel.`
            : `Give the ${user.area} connection "${user.name}" a single Redis server of its own (another url or prefix than the cache connection "${shared}"), or remove .${kind}() if the cache server is a single one.`,
      },
    );
  }
}

/** The check of the drivers that run on one Redis server only. */
export const redisSingleServer: RedisSingleServer = new RedisSingleServerImpl();
