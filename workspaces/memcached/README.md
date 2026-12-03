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

                                                                     ░██                        ░██
                                                                     ░██                        ░██
░█████████████  ░███████ ░█████████████  ░███████  ░██████  ░███████ ░████████  ░███████  ░████████
░██   ░██   ░██░██    ░██░██   ░██   ░██░██    ░██      ░██░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░█████████░██   ░██   ░██░██        ░███████░██       ░██    ░██░█████████░██    ░██
░██   ░██   ░██░██       ░██   ░██   ░██░██    ░██░██   ░██░██    ░██░██    ░██░██       ░██   ░███
░██   ░██   ░██ ░███████ ░██   ░██   ░██ ░███████  ░█████░██░███████ ░██    ░██ ░███████  ░█████░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 memcached
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/cache-memcached

The Memcached driver of the Leyyo cache, through memcache-client. It is the only package that
installs `memcache-client`; applications import `MemcacheClient` and `MemcacheClientOptions` from
`@leyyo/cache-memcached/sdk`. The main entry does not re-export them: importing the driver loads no
memcache-client, and the driver loads it when a connection opens.

**Breaking:** `MemcacheClient` and `MemcacheClientOptions` no longer come from
`@leyyo/cache-memcached`. A project that imported them from there changes the import:

```ts
import { MemcacheClient } from '@leyyo/cache-memcached/sdk';
```

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-memcached
```

```ts
import { CACHE_MEMCACHED_CONFIG, CacheMemcached } from '@leyyo/cache-memcached';

CacheMemcached.configure(CACHE_MEMCACHED_CONFIG); // CACHE_MEMCACHED_SERVER
CacheMemcached.create('pages')
  .configure({ server: 'cache-1:11211', prefix: 'web' })
  .native({ tls: {} }) // the options of memcache-client: TLS, the certificate verified
  .attach();
```

A connection opens on its first command (see "When a connection opens" of `@leyyo/cache`); its
config is still read and checked at start. `CACHE_MEMCACHED_EAGER=true` (or `eager: true`) opens it
at start, and `CACHE_EAGER` wins over both. `.native` before the open throws
`leyyo.cache.not-open`.

| Key                                  | Field                                                      |
| ------------------------------------ | ---------------------------------------------------------- |
| `CACHE_MEMCACHED_SERVER`             | `server`, `host:port`                                      |
| `CACHE_MEMCACHED_PREFIX`             | `prefix`; the service name when missing                    |
| `CACHE_MEMCACHED_COMMAND_TIMEOUT_MS` | `commandTimeoutMs`; 2000, `0` for no limit                 |
| `CACHE_MEMCACHED_EAGER`              | `eager`; opens at start, off when missing                  |
| `CACHE_MEMCACHED_INSECURE_REASON`    | `insecure.reason`; the exception from the transport policy |

**Behaviour change (2026-12-02, common-1660):** off loopback the connection must be protected by
TLS with the server's certificate verified, in every environment, through the transport policy of
`@leyyo/core` (`transportPolicy`). Before, plain connections went as they were.

- Off loopback, a server without `tls` in `.native(...)`, or with `tls: { rejectUnauthorized: false }`, is refused at attach (or when the config is read, at start) with
  `leyyo.core.transport.refused`. On loopback (`localhost`, `127.0.0.1`, `::1`) nothing changes.
- Fix: turn TLS on at the server and give `.native({ tls: {} })`, a private CA as `tls: { ca }`, never `rejectUnauthorized: false`. Only when something else protects the path (a service mesh doing mTLS, a server on a
  closed network), give the connection an exception with its reason,
  `.configure({ ..., insecure: { reason: 'mTLS by the mesh' } })` or `CACHE_MEMCACHED_INSECURE_REASON`, or
  trust the network of the deployment (`TRANSPORT_TRUSTED_HOSTS`). The reason is required in
  `staging` and `production`; every exception is warned about once and listed in the health output
  (`transport-exceptions`).

- `CACHE_MEMCACHED_COMMAND_TIMEOUT_MS` (`commandTimeoutMs`, 2000 by default, `0` for no limit)
  bounds every command: one without an answer by then fails with `CacheTimeoutError` (504), which
  leaves the connection up and which cache-aside reads as a miss. Leyyo gives the same value to
  memcache-client as `cmdTimeout` (5000 ms of its own when the limit is off), which then drops the
  socket, so the next command connects again. Opening is bounded by `connectTimeout` (5000 ms of
  memcache-client) plus the command timeout. TCP keepalive stays on, as memcache-client sets it.
- memcache-client reads no variable of its own, so the keys have no aliases. The other options go
  to memcache-client through `.native(...)`; Leyyo sets `ignoreNotStored` and the lifetime of every
  write.
- Memcached has no sets and no scripts. A key holds one encoded text (a value, a value with its
  revision, a retired revision or a set), and revision-guarded writes and sets read, check and
  write with CAS, retrying when another writer came first. After 16 lost rounds `setIfNewer`
  answers `false` (the value stays out of the cache) and `retire` and `addToSet` fail with
  `CacheConflictError` (409), which leaves the connection up.
- An error reply of the server never marks the connection down: a `SERVER_ERROR` of a limit (out of
  memory, a value too large) is `CacheQuotaError` (429), any other reply (`SERVER_ERROR`,
  `CLIENT_ERROR`, `ERROR`) `CacheServerError` (cache-t112, cache-t117). A socket that fails or
  closes is `CacheUnavailableError`.
- A plain `set` replaces the revision a key remembers; use `setIfNewer` for keys guarded by a
  revision.
- Keys, with their prefix, are at most 250 bytes without whitespace or control characters; others
  are a `DeveloperError` (`leyyo.cache.memcached.invalid-key`). A TTL above 30 days is sent as a
  Unix time, as Memcached expects. Values are at most the server's item size (1 MB by default).
- Text another client wrote under the same keys reads as missing.
- memcache-client has no SASL; off loopback the connection needs `tls` (or an exception, see
  the behaviour change above).
- `tslib` is a dependency because `memcache-parser`, which memcache-client uses, requires it
  without declaring it.

<!-- lists:start -->

## Environment variables

| Key                                  | Type                 | Default    | Secret | Aliases |
| ------------------------------------ | -------------------- | ---------- | ------ | ------- |
| `CACHE_MEMCACHED_SERVER`             | text                 | (required) |        |         |
| `CACHE_MEMCACHED_PREFIX`             | text \| undefined    | (optional) |        |         |
| `CACHE_MEMCACHED_COMMAND_TIMEOUT_MS` | integer              | `2000`     |        |         |
| `CACHE_MEMCACHED_EAGER`              | boolean \| undefined | (optional) |        |         |
| `CACHE_MEMCACHED_INSECURE_REASON`    | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                | Message                                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `leyyo.cache.memcached.invalid-key` | A Memcached key, with its prefix, is at most 250 bytes without whitespace or control characters |
| `leyyo.cache.not-open`              | The Memcached client exists once the connection is opened                                       |

## Literals

The package defines no literals.

<!-- lists:end -->
