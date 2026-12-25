<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                             ░██
                             ░██
 ░███████  ░██████  ░███████ ░████████  ░███████
░██    ░██      ░██░██    ░██░██    ░██░██    ░██
░██        ░███████░██       ░██    ░██░█████████
░██    ░██░██   ░██░██    ░██░██    ░██░██
 ░███████  ░█████░██░███████ ░██    ░██ ░███████

                        ░██░██
                        ░██
░██░████░███████  ░████████░██ ░███████
░███   ░██    ░██░██    ░██░██░██
░██    ░█████████░██    ░██░██ ░███████
░██    ░██       ░██   ░███░██       ░██
░██     ░███████  ░█████░██░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 redis
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (redis).

# @leyyo/cache-redis

The Redis driver of the Leyyo cache, through node-redis. It is the only package that installs
`redis`; applications and other leyyo packages import it from `@leyyo/cache-redis/sdk`
(`createClient`, `createCluster`, `ErrorReply`, `SocketClosedUnexpectedlyError`,
`RedisClusterOptions`). The main entry does not re-export it: importing the driver loads no
node-redis, and the driver loads it when a connection opens.

**Breaking:** these names no longer come from `@leyyo/cache-redis`. A project that imported them
from there changes the import:

```ts
import { createClient, ErrorReply } from '@leyyo/cache-redis/sdk';
```

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-redis
```

```ts
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

CacheRedis.configure(CACHE_REDIS_CONFIG); // CACHE_REDIS_URL, CACHE_REDIS_PREFIX
CacheRedis.named('sessions').configure({ url: sessionsUrl, prefix: 'auth', eager: true }); // options
```

A connection opens on its first command (see "When a connection opens" of `@leyyo/cache`); its
config is still read and checked at start. `CACHE_REDIS_EAGER=true` (or `eager: true`) opens it at
start, and `CACHE_EAGER` wins over both. `.native` before the open throws `leyyo.cache.not-open`.

| Key                              | Field                                                      |
| -------------------------------- | ---------------------------------------------------------- |
| `CACHE_REDIS_URL`                | `url`, `rediss://user:password@host:6379/0` (secret)       |
| `CACHE_REDIS_PREFIX`             | `prefix`; the service name when missing                    |
| `CACHE_REDIS_COMMAND_TIMEOUT_MS` | `commandTimeoutMs`; 2000, `0` for no limit                 |
| `CACHE_REDIS_EAGER`              | `eager`; opens at start, off when missing                  |
| `CACHE_REDIS_INSECURE_REASON`    | `insecure.reason`; the exception from the transport policy |

**Behaviour change (2026-12-02, common-1660):** off loopback the connection must be protected by
TLS with the server's certificate verified, in every environment, through the transport policy of
`@leyyo/core` (`transportPolicy`). Before, `redis://` addresses (with `AUTH` and its password in plain text) went as they were.

- Off loopback, a `redis://` URL, or `rediss://` with `.native({ socket: { rejectUnauthorized: false } })`, is refused at attach (or when the config is read, at start) with
  `leyyo.core.transport.refused`. On loopback (`localhost`, `127.0.0.1`, `::1`) nothing changes.
- Fix: use `rediss://` and give a private CA as `.native({ socket: { tls: true, ca } })`, never `rejectUnauthorized: false`. Only when something else protects the path (a service mesh doing mTLS, a server on a
  closed network), give the connection an exception with its reason,
  `.configure({ ..., insecure: { reason: 'mTLS by the mesh' } })` or `CACHE_REDIS_INSECURE_REASON`, or
  trust the network of the deployment (`TRANSPORT_TRUSTED_HOSTS`). The reason is required in
  `staging` and `production`; every exception is warned about once and listed in the health output
  (`transport-exceptions`).

- `CACHE_REDIS_COMMAND_TIMEOUT_MS` (`commandTimeoutMs`, 2000 by default, `0` for no limit) bounds
  every command: one without an answer by then fails with `CacheTimeoutError` (504), which leaves
  the connection up and which cache-aside reads as a miss. node-redis's own command timeout covers
  only the wait before a command is written, and a socket to a server lost without a reset waits
  for its answer until the system gives up (about 15 minutes), so on a timeout the client of one
  server (or of a proxy) is replaced: a new one connects first, then the old one is closed.
  **Behaviour change (2026-12-25):** when the new one cannot connect either (a frozen host, dropped packets;
  known after the connect bound below, 7 seconds by default), the old one is dropped too: commands fail at once with
  `CacheUnavailableError`, an optional connection is down, and the connect is tried again every 0.5 to 5
  seconds until the server is back (cache-t242). Before, every command of the outage waited for its timeout. A
  cluster client is left to watch its nodes itself. A connect and the probe of the server are
  bounded by the socket's `connectTimeout` (5000 ms of node-redis) plus the command timeout, and a
  close by the command timeout (then the client is destroyed); `deleteByPrefix` bounds each of its
  steps. TCP keepalive stays on, as node-redis sets it (`keepAlive`, first probe after 30 s).
- The URL is a secret (it may hold a password), so it has no alias; node-redis reads no variable of
  its own. A connection named `sessions` reads `CACHE_REDIS_SESSIONS_*`.
- `.native(...)` takes the options of node-redis's `createClient`; the URL of the options wins and
  Leyyo sets `disableOfflineQueue`.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`. An error reply of the server never marks the connection down (cache-t121,
  cache-t125): a limit (`OOM`, `BUSY`, `LOADING`, `TRYAGAIN`, too many clients) is `CacheQuotaError`
  (429), any other reply (`WRONGTYPE`, `READONLY`, `MISCONF`, ...) `CacheServerError`.
- A lost connection is logged once (`cache connection lost, reconnecting`) and once when it is back
  (`cache connection is back`), never per failed try or per command (cache-t181). Calls made on the
  client of `.native` are the application's own: it handles and logs their failures.
- **Topology** (`topology` of the connection), said once in the setup:

  | Setup        | Servers                                                 | What changes                                                                                                                          |
  | ------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
  | nothing      | one server                                              | transactions and the scripts of several keys (`follow`, `setLinked`, `purge`) run as one command                                      |
  | `.cluster()` | a Redis Cluster; the URL is its first node              | the cluster client; commands of several keys (`getMany`, `setMany`, `delete`) go key by key, the scripts of several keys take steps   |
  | `.proxy()`   | servers behind a proxy that shares the keys (Twemproxy) | RESP2 without `HELLO`, `CLIENT SETINFO`, `INFO` or `QUIT`; never `MULTI` (a pipeline instead); the scripts of several keys take steps |

  A value and its revision (`setIfNewer`, `retire`) live in one key, so those scripts run as one
  command everywhere. A value never starts with `\x01`, the mark of a value with its revision
  (cache-t180).

## What the server is

A connection set up as one server (neither `.cluster()` nor `.proxy()`) asks its server what it
is before it opens (at start when it is eager, else on its first command): a short connection with RESP2, without client info and without reconnecting,
sends `PING` and `INFO cluster`. A cluster node, or a proxy that refuses `INFO` (an error, or a
closed connection as Twemproxy does), or a Redis Sentinel (`INFO server`, asked of a server that says
nothing of a cluster; cache-t229), is the developer error `leyyo.cache.redis.wrong-topology`
when it opens, instead of `MOVED` errors later or an open that hangs (node-redis opens with
`HELLO` and `CLIENT SETINFO`, which a proxy answers by closing the socket, and reconnects
forever). A user whose ACL denies `INFO` is not checked. A failure of the network comes out as
the cache's unavailable error, as before.

## Redis Sentinel

This driver does not follow a failover of Redis Sentinel: use `CacheIoredis` of
`@leyyo/cache-ioredis`, which does. node-redis has another client for it (`createSentinel`), which
this package does not make.

- The URL of a sentinel is refused when the connection opens (`leyyo.cache.redis.wrong-topology`).
- A connection to the primary itself opens and works until the failover. After an ordered one it
  stayed on the old server, which refused every write once it was a replica (`READONLY`:
  `CacheServerError`), from 11 s after the order until the run ended at 25 s (tried on Redis
  8, 2026-12-24). Earlier versions of this README named Sentinel as supported; it never was.

## Drivers that need a single server

The Redis drivers of search, vector, timeseries and pubsub run on one server: their commands do
not span the shards of a Redis Cluster, and a proxy does not pass them.

- The connection a driver opens itself is set up with `.singleServer({ area, name })`: the check
  above then fails with `leyyo.cache.redis.not-single-server`, named after the driver.
- A cache connection the driver would share is refused when its setup says `.cluster()` or
  `.proxy()` (`redisSingleServer.assertShareable`); one set up as a single server has been
  checked by its own open.
- `redisSingleServer.verify(client, user)` and `kindOf(client)` ask an open client the same
  questions.

<!-- lists:start -->

## Environment variables

| Key                              | Type                 | Default    | Secret | Aliases |
| -------------------------------- | -------------------- | ---------- | ------ | ------- |
| `CACHE_REDIS_URL`                | text                 | (required) | secret |         |
| `CACHE_REDIS_PREFIX`             | text \| undefined    | (optional) |        |         |
| `CACHE_REDIS_COMMAND_TIMEOUT_MS` | integer              | `2000`     |        |         |
| `CACHE_REDIS_EAGER`              | boolean \| undefined | (optional) |        |         |
| `CACHE_REDIS_INSECURE_REASON`    | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                  | Message                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `leyyo.cache.not-open`                | The Redis client exists once the connection is opened                          |
| `leyyo.cache.redis.not-single-server` | The \<user.area> connection "\<user.name>" runs on \<what>\<…>                 |
| `leyyo.cache.redis.wrong-topology`    | The cache connection "\<name>" is set up as one server, but its server is \<…> |
| `leyyo.cache.topology-repeated`       | The topology is set once                                                       |

## Literals

The package defines no literals.

<!-- lists:end -->
