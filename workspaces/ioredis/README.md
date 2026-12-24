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
`@leyyo/cache-redis` does, for applications that already use ioredis (its reconnect strategy, its
options), and it is the driver for Redis Sentinel.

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
  .native({ connectTimeout: 5000 }) // the options of ioredis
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
  | nothing      | one server, or a primary with Redis Sentinel (below)    | transactions and the scripts of several keys (`follow`, `setLinked`, `purge`) run as one command                                      |
  | `.cluster()` | a Redis Cluster; the URL is its first node              | the cluster client; commands of several keys (`getMany`, `setMany`, `delete`) go key by key, the scripts of several keys take steps   |
  | `.proxy()`   | servers behind a proxy that shares the keys (Twemproxy) | RESP2 without `HELLO`, `CLIENT SETINFO`, `INFO` or `QUIT`; never `MULTI` (a pipeline instead); the scripts of several keys take steps |

  A value and its revision (`setIfNewer`, `retire`) live in one key, so those scripts run as one
  command everywhere. A value never starts with `\x01`, the mark of a value with its revision
  (cache-t180).

## On Redis Sentinel

A primary with replicas and sentinels is set up with ioredis's own options, on a connection without
`.cluster()` or `.proxy()`:

```ts
CacheIoredis.create('sessions')
  .configure({ url, prefix: 'auth' }) // rediss://user:password@any-host/0
  .native({
    sentinels: [
      { host: 'sentinel-0', port: 26379 },
      { host: 'sentinel-1', port: 26379 },
      { host: 'sentinel-2', port: 26379 },
    ],
    name: 'mymaster', // the name the sentinels monitor the primary under
    sentinelPassword,
    sentinelTLS: {}, // TLS to the sentinels; a private CA: { ca }
  })
  .attach();
```

- ioredis asks the sentinels for the primary and connects to the address they give. Of the `url`
  only the user, the password, the database and `rediss:` count; its host is never opened.
- There are no `CACHE_IOREDIS_*` keys for the sentinels: read their addresses from the config of the
  application, never write them into the code.
- An empty `sentinels` or a missing `name` is `leyyo.cache.ioredis.sentinel-options` at attach. The
  address of a sentinel in `url`, without `sentinels`, is `leyyo.cache.ioredis.wrong-topology` when
  the connection opens (cache-t226).
- Leyyo sets three options of ioredis that a failover needs (cache-t228); a value of your own wins:

  | Option                     | Leyyo's default                            | Why                                                                                                                                                               |
  | -------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `failoverDetector`         | `true`                                     | the connection listens to the sentinels and leaves the old primary when they tell the switch; it costs one connection per sentinel (`sentinelMaxConnections`, 10) |
  | `sentinelCommandTimeout`   | `commandTimeoutMs`                         | a sentinel that takes the connection and never answers is left for the next one; ioredis has no limit                                                             |
  | `enableTLSForSentinelMode` | `true` with `rediss://` or `tls`, else off | without it ioredis goes to the servers in plain text although TLS was asked for                                                                                   |

- **Transport policy** (cache-t225): the sentinels and the servers are two legs, and each needs
  verified TLS off loopback: `sentinelTLS` for the sentinels, `rediss://` or `tls` for the servers.
  The sentinels are checked at attach, and so are the servers when the sentinels are off loopback;
  the address of a server the sentinels name is checked again before ioredis connects to it, so
  sentinels on loopback cannot send the password elsewhere in plain text. The exception is the usual
  one, `insecure: { reason }`, for both legs, or `TRANSPORT_TRUSTED_HOSTS`, which must match the
  addresses the sentinels name too (often IP addresses). Without verified TLS on both legs and
  without a reason of the connection, only the sentinels of the setup are used, not those they tell
  of (`updateSentinels`).

**What a failover costs.** Measured on one machine with a primary, a replica and three sentinels
(`down-after-milliseconds` 2000), a command timeout of 500 ms and a write and a read every 20 ms
(2026-12-24, three runs each):

| Failover                      | Commands fail                                | An idle connection moves after | Without `failoverDetector`                                                               |
| ----------------------------- | -------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| ordered (`SENTINEL FAILOVER`) | for 0.04 to 0.2 s, about 1 s after the order | 1.2 to 1.4 s                   | the connection stays on the old primary for 11 s, and nine in ten of its writes are lost |
| the primary freezes           | for 4.2 to 4.8 s                             | 3.5 to 4.3 s                   | commands fail as long, but an idle connection had not moved after 16 s                   |

- Commands fail with `CacheUnavailableError`, on a frozen primary with `CacheTimeoutError` first;
  cache-aside reads both as a miss. The loss and the return are logged once each.
- Redis answers a write before its replicas have it. In an ordered failover the replica is promoted
  up to a second before the sentinels tell the switch, and what the old primary takes in between is
  gone: 32 to 39 acknowledged writes, 0.7 to 0.8 s of them, in the runs above. A lost `delete` leaves
  the old value until its TTL. `min-replicas-to-write 1` on the servers makes a primary without its
  replica refuse writes instead. Not run here: more than one replica, sentinels on machines of
  their own, TLS to a real Sentinel set.

## What the server is

A connection set up as one server (neither `.cluster()` nor `.proxy()`) asks its server what it
is before it opens (at start when it is eager, else on its first command): a short connection with RESP2, without the ready check and client info and
without reconnecting, sends `PING` and `INFO cluster`. A cluster node, or a proxy that refuses
`INFO` (an error, or a closed connection as Twemproxy does), or a Redis Sentinel (`INFO server`, asked
of a server that says nothing of a cluster), is the developer error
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

| Code                                      | Message                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `leyyo.cache.ioredis.sentinel-options`    | The Redis Sentinel setup of the cache connection "\<_name>" has no \<option>   |
| `leyyo.cache.ioredis.transaction-aborted` | A transaction without WATCH was aborted                                        |
| `leyyo.cache.ioredis.wrong-topology`      | The cache connection "\<name>" is set up as one server, but its server is \<…> |
| `leyyo.cache.not-open`                    | The ioredis client exists once the connection is opened                        |

## Literals

The package defines no literals.

<!-- lists:end -->
