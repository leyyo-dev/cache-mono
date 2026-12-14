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

░██                                  ░██░██
                                     ░██
░██ ░███████ ░██░████░███████  ░████████░██ ░███████
░██░██    ░██░███   ░██    ░██░██    ░██░██░██
░██░██    ░██░██    ░█████████░██    ░██░██ ░███████
░██░██    ░██░██    ░██       ░██   ░███░██       ░██
░██ ░███████ ░██     ░███████  ░█████░██░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 redis
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (ioredis).

# @leyyo/cache-ioredis

The Redis driver of the Leyyo cache, through ioredis. It is the only package that installs
`ioredis`; applications and other leyyo packages import `Redis` and `RedisOptions` from
`@leyyo/cache-ioredis/sdk`. The main entry does not re-export them: importing the driver loads no
ioredis, and the driver loads it when a connection opens. It does what
`@leyyo/cache-redis` does, for applications that already use ioredis (Sentinel, its reconnect
strategy, its options).

**Breaking:** `Redis` and `RedisOptions` no longer come from `@leyyo/cache-ioredis`. A project
that imported them from there changes the import:

```ts
import { Redis, type RedisOptions } from '@leyyo/cache-ioredis/sdk';
```

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-ioredis
```

```ts
import { CACHE_IOREDIS_CONFIG, CacheIoredis } from '@leyyo/cache-ioredis';

CacheIoredis.configure(CACHE_IOREDIS_CONFIG); // CACHE_IOREDIS_URL, _PREFIX
CacheIoredis.create('sessions')
  .configure({ url: sessionsUrl, prefix: 'auth' })
  .native({ sentinels, name: 'mymaster' }) // the options of ioredis
  .attach();
```

A connection opens on its first command (see "When a connection opens" of `@leyyo/cache`); its
config is still read and checked at start. `CACHE_IOREDIS_EAGER=true` (or `eager: true`) opens it
at start, and `CACHE_EAGER` wins over both. `.native` before the open throws
`leyyo.cache.not-open`.

| Key                                | Field                                                      |
| ---------------------------------- | ---------------------------------------------------------- |
| `CACHE_IOREDIS_URL`                | `url`, `rediss://user:password@host:6379/0` (secret)       |
| `CACHE_IOREDIS_PREFIX`             | `prefix`; the service name when missing                    |
| `CACHE_IOREDIS_COMMAND_TIMEOUT_MS` | `commandTimeoutMs`; 2000, `0` for no limit                 |
| `CACHE_IOREDIS_EAGER`              | `eager`; opens at start, off when missing                  |
| `CACHE_IOREDIS_INSECURE_REASON`    | `insecure.reason`; the exception from the transport policy |

**Behaviour change (2026-12-02, common-1660):** off loopback the connection must be protected by
TLS with the server's certificate verified, in every environment, through the transport policy of
`@leyyo/core` (`transportPolicy`). Before, `redis://` addresses (with `AUTH` and its password in plain text) went as they were.

- Off loopback, a `redis://` URL without `tls` in `.native(...)`, or TLS with `tls: { rejectUnauthorized: false }`, is refused at attach (or when the config is read, at start) with
  `leyyo.core.transport.refused`. On loopback (`localhost`, `127.0.0.1`, `::1`) nothing changes.
- Fix: use `rediss://` and give a private CA as `.native({ tls: { ca } })`, never `rejectUnauthorized: false`. Only when something else protects the path (a service mesh doing mTLS, a server on a
  closed network), give the connection an exception with its reason,
  `.configure({ ..., insecure: { reason: 'mTLS by the mesh' } })` or `CACHE_IOREDIS_INSECURE_REASON`, or
  trust the network of the deployment (`TRANSPORT_TRUSTED_HOSTS`). The reason is required in
  `staging` and `production`; every exception is warned about once and listed in the health output
  (`transport-exceptions`).

- `CACHE_IOREDIS_COMMAND_TIMEOUT_MS` (`commandTimeoutMs`, 2000 by default, `0` for no limit) bounds
  every command: one without an answer by then fails with `CacheTimeoutError` (504), which leaves
  the connection up and which cache-aside reads as a miss. Leyyo gives the same value to ioredis as
  `commandTimeout` and `socketTimeout`: a socket that holds commands and gets no data for that long
  (a server lost without a reset) is destroyed and ioredis connects again, instead of waiting until
  the system gives up (about 15 minutes). A connect and the probe of the server are bounded by
  `connectTimeout` (10000 ms of ioredis) plus the command timeout. TCP keepalive stays on, as
  ioredis sets it (`keepAlive`, first probe after 30 s).
- Its keys are not `CACHE_REDIS_*`, so both Redis drivers can be loaded in one process. The URL is a
  secret, so it has no alias.
- `.native(...)` takes the options of ioredis as they are. Leyyo sets `lazyConnect` (Leyyo opens the
  connection itself), `enableOfflineQueue: false` and `keyPrefix` (the prefix comes from the
  options); given ones are ignored with a warning.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`. An error reply of the server never marks the connection down (cache-t86,
  cache-t92): a limit (`OOM`, `BUSY`, `LOADING`, `TRYAGAIN`, too many clients) is `CacheQuotaError`
  (429), any other reply (`WRONGTYPE`, `READONLY`, `MISCONF`, ...) `CacheServerError`. ioredis
  reconnects on its own.
- A lost connection is logged once (`cache connection lost, reconnecting`) and once when it is back
  (`cache connection is back`), never per failed try or per command (cache-t182). Calls made on the
  client of `.native` are the application's own: it handles and logs their failures.
- **Topology** (`topology` of the connection), said once in the setup:

  | Setup        | Servers                                                 | What changes                                                                                                                          |
  | ------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
  | nothing      | one server, or a primary with Sentinel                  | transactions and the scripts of several keys (`follow`, `setLinked`, `purge`) run as one command                                      |
  | `.cluster()` | a Redis Cluster; the URL is its first node              | the cluster client; commands of several keys (`getMany`, `setMany`, `delete`) go key by key, the scripts of several keys take steps   |
  | `.proxy()`   | servers behind a proxy that shares the keys (Twemproxy) | RESP2 without `HELLO`, `CLIENT SETINFO`, `INFO` or `QUIT`; never `MULTI` (a pipeline instead); the scripts of several keys take steps |

  A value and its revision (`setIfNewer`, `retire`) live in one key, so those scripts run as one
  command everywhere. A value never starts with `\x01`, the mark of a value with its revision
  (cache-t180).

## What the server is

A connection set up as one server (neither `.cluster()` nor `.proxy()`) asks its server what it
is before it opens (at start when it is eager, else on its first command): a short connection with RESP2, without the ready check and client info and
without reconnecting, sends `PING` and `INFO cluster`. A cluster node, or a proxy that refuses
`INFO` (an error, or a closed connection as Twemproxy does), is the developer error
`leyyo.cache.ioredis.wrong-topology` when it opens, instead of `MOVED` errors later or an open
that hangs. A user whose ACL denies `INFO` is not checked; a failure of the network comes out as the
cache's unavailable error, as before.

<!-- lists:start -->

## Environment variables

| Key                                | Type                 | Default    | Secret | Aliases |
| ---------------------------------- | -------------------- | ---------- | ------ | ------- |
| `CACHE_IOREDIS_URL`                | text                 | (required) | secret |         |
| `CACHE_IOREDIS_PREFIX`             | text \| undefined    | (optional) |        |         |
| `CACHE_IOREDIS_COMMAND_TIMEOUT_MS` | integer              | `2000`     |        |         |
| `CACHE_IOREDIS_EAGER`              | boolean \| undefined | (optional) |        |         |
| `CACHE_IOREDIS_INSECURE_REASON`    | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                      | Message                                                 |
| ----------------------------------------- | ------------------------------------------------------- |
| `leyyo.cache.ioredis.transaction-aborted` | A transaction without WATCH was aborted                 |
| `leyyo.cache.not-open`                    | The ioredis client exists once the connection is opened |

## Literals

The package defines no literals.

<!-- lists:end -->
