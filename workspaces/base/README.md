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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/cache

The cache base of the Leyyo platform for Node.js. A driver (`@leyyo/cache-redis`, ...) creates a
named connection; this package gives every connection the same API, prefixes the keys, checks the
input and turns the driver's failures into its error classes: a lost connection into
`CacheUnavailableError` (503), a command without an answer in time into `CacheTimeoutError` (504),
a limit of the server (`OOM`, `BUSY`, `LOADING`, a value too large) into `CacheQuotaError` (429), a
write that keeps losing to other writers into `CacheConflictError` (409) and any other error reply
of the server (`WRONGTYPE`, `READONLY`, ...) into `CacheServerError`. Only `CacheUnavailableError`
marks a connection down (`dsr.10.1`, `dsr.10.2`); a driver maps its library's replies in
`errorClassOf`. The lifecycle calls are mapped the same way: `connect()` on a server that cannot be
reached fails with `CacheUnavailableError` (a refused secret with `CacheServerError`), and a
`close()` whose shutdown fails with it too, never with an error of the driver's library, which
stays in the "Caused by" section of the stack; a `connect` aborted through its signal ends with
the reason of the abort.

```ts
import { cache } from '@leyyo/cache';
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

CacheRedis.configure(CACHE_REDIS_CONFIG); // `main`, reads CACHE_REDIS_* at bootstrap, opens on its first command

const main = cache.get('main');
await main.set('order:1', json, 600);
await main.setIfNewer('order:1', json, revision, 600); // refused when a newer revision is cached
await main.retire('order:1', revision, 600); // after the record changed in the store
```

| Method                                           | What it does                                                                                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get`, `getMany`                                 | values, `undefined` when missing; `getMany` keeps order                                                                                                    |
| `set`, `setMany`                                 | values with a TTL in seconds, in one command                                                                                                               |
| `setIfAbsent(key, value, ttl)`                   | writes only a missing key (`SET NX EX`, memcached `add`); one of concurrent callers wins                                                                   |
| `setIfNewer(key, value, revision, ttl)`          | writes unless a higher revision is cached or remembered                                                                                                    |
| `retire(key, revision, ttl)`                     | removes the value and remembers the revision                                                                                                               |
| `delete(keys)`                                   | removes values and their revisions                                                                                                                         |
| `deleteIfEqual(key, value)`                      | removes the key only while it holds the value, in one step (a script on Redis, `cas` on memcached): frees an own claim of `setIfAbsent`, never another's   |
| `addToSet`, `members`                            | sets of strings, e.g. every key that belongs to a record                                                                                                   |
| `addRefs(ref, keys, ttl)`                        | a reference set of keys of this cache, kept as full keys                                                                                                   |
| `fullKey(key)`                                   | the key with the prefix: what a link holds                                                                                                                 |
| `setLinked({ target, links, ref, value? }, ttl)` | writes links holding the full key of the target, only the links to its reference, and the value when given; one atomic script on Redis                     |
| `follow(link)`                                   | the value of the full key a link holds, dropping a link whose target is gone, from its reference too; one script on Redis                                  |
| `purge(refs, keys)`                              | removes reference sets with their keys, and keys; one atomic script on Redis                                                                               |
| `deleteByPrefix(prefix)`                         | removes every key under a prefix with `SCAN`, for a clear asked by hand; only when `canScan` (Redis alone or a cluster, not behind a proxy, not Memcached) |
| `ping`                                           | for health checks                                                                                                                                          |

- Keys are `<prefix>:<key>`; the prefix is the service name unless the options (or the config's
  `CACHE_{DRIVER}_PREFIX`) set one.
- Values are strings; serializing is the caller's job.
- `@leyyo/cache/testing` has `CacheMemory` (for tests of code that uses a cache:
  `CacheMemory.create().configure({}).attach()`) and `cacheSuite` (of `@leyyo/cache-testing`), the tests every driver passes.

## Setup

Every driver (the leyyo `dsr` rule) has a class `Cache{Driver}` on `CacheBase<N, O, C>`, its setup
`Cache{Driver}Setup`, an options type `Cache{Driver}Options` (with `prefix`), a config class
`Cache{Driver}Config` and its FQN `CACHE_{DRIVER}_CONFIG`. `create(name?)` gives the setup; the
name is `main` without one.

| Method               | Takes                                                                               |
| -------------------- | ----------------------------------------------------------------------------------- |
| `.configure(value)`  | required, once: the options, or the config (FQN, class or arrow), read at bootstrap |
| `.native(options)`   | optional, once: the library's own options                                           |
| `.hook(h, options?)` | optional, repeatable: a hook of this connection only (see "Hooks")                  |
| `.optional()`        | optional, once: the application starts without it (see "Optional connections")      |
| `.attach()`          | adds the connection to the pool (`cache.get(name)`); see "When a connection opens"  |

The config of a driver is an on-demand section: an application that gives options sets none of
its keys. A connection named other than `main` reads `CACHE_{DRIVER}_{NAME}_*`.

The options every driver's options extend (`CacheOptions`):

| Option             | What it does                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `prefix`           | the prefix of every key; the service name by default, so keys read `<service>:<key>`                                                      |
| `commandTimeoutMs` | the longest wait for one command (2000; `0` waits without a limit), then `CacheTimeoutError`                                              |
| `eager`            | opens the connection at bootstrap instead of on its first command (see "When a connection opens")                                         |
| `connectionScope`  | `process` (the default) or `request`: how long the client lives, in code only; `request` is reserved, every driver refuses it (see below) |

### Connection scope

`connectionScope` of the options (`CacheConnectionScope`) says how long the client lives: `process`
(the default) opens it once (at bootstrap when the connection is eager, else on its first command)
and shares it with every command until shutdown, so `native` is one object for the process.
`request` is for runtimes that forbid reusing a socket across requests (Cloudflare Workers): one
client per request, so `native` belongs to the request that reads it and is never kept in a field
or across requests. `cache.get(name).connectionScope` tells the scope, once the config is loaded
for a connection that reads its config.

- It is given in code only (`.configure({ connectionScope })`): no driver config reads it, since it
  follows the runtime, not the deployment.
- Every driver runs `process` only today (Redis, ioredis, Memcached and the memory cache). `request`
  on one is the developer error `leyyo.cache.unsupported-scope`, never ignored: at `.attach()` for
  options in code, or at start when a driver turns the values of its config into options that ask
  for it (cache-t160). A driver that runs per request adds `request` to its `connectionScopes`.
- The scope does not change when a connection opens: a `process` connection is still left for its
  first command unless it is eager.
- A connection of the `request` scope never opens at start, also on a driver that opens at start by
  default: `eager: true` in its options, or `CACHE_{DRIVER}_EAGER` in its driver's config, is the
  developer error `leyyo.cache.eager-request`, at `.attach()` for options in code or at start for a
  config, and `CACHE_EAGER=true` fails the start with it too while such a connection is attached
  (cache-t161, cache-t183).

## When a connection opens

A cache only sends commands to its server (its `direction` is `outbound`), so a connection opens
on its first command, not at bootstrap. Until then its driver has loaded no library and made no
connection; concurrent first commands share one open.

- `CacheHost` reads and checks the config of every attached connection at bootstrap, opened or
  not: a missing or wrong key stops the start.
- A connection may be attached later than that: inside a bootstrap or a ready hook of the
  application (a driver chosen by the config, loaded with `await import(...)`), or while the
  application runs. `CacheHost` takes it in as it is attached, nothing to declare: its first
  command opens it, it has its health check and closes at shutdown. During the start its config is
  checked and an eager one opened before the application runs, so a wrong key or an unreachable
  server still stops the start (the `ready` or `verify` hook `CacheHost.connectLate`); while the
  application runs such a failure is logged as an error and the command fails
  (cache-t216 … cache-t221, cache-t223). `@OnBootstrap({ before: [CacheHost] })` is not needed for it (it works too, cache-t222). The
  module of `@leyyo/cache` (or a driver) must be imported before `lifecycle.start()`, as for every
  class with hooks: a host first loaded by an `import()` inside a hook never joins the start.
- A config reference the driver cannot read is a developer error with core's keys, the same in every
  area: `leyyo.core.config.no-config` when the setup is built (`.attach()`, or the start for a setup
  that is not attached) and the driver has no config, so it takes options only, or its config is not
  a `@Config` class (for a name other than `main`); `leyyo.core.config.wrong-config` when the
  options are read at start and the reference names another driver's config. Both carry `area`
  (`cache`) and `name` (the connection) in their params; `wrong-config` adds `expected` and
  `actual`, the two config classes.
- A wrong secret, a server that is down or a wrong topology shows on the first command, which
  fails with the error of the open (`CacheUnavailableError` for a server it cannot reach); a
  required connection tries to open again on its next command. After shutdown no command opens it
  again.
- The health check of a connection that has not opened yet is `UP` (idle), so readiness does not
  wait for it.
- `.native` before the open throws the developer error `leyyo.cache.not-open`: await
  `connection.connect()` first, read it after a command, or make the connection eager.
- The memory cache (`CacheMemory`) opens nothing real and loads no library, so it opens at
  bootstrap by default; `eager: false` leaves it for its first command too.

An eager connection opens at bootstrap; a required one that cannot open stops the start. Whether
a connection is eager, the first that is set wins:

| Where                                                                                               | Reaches                               |
| --------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `CACHE_EAGER` (`CacheConfig`, `CACHE_CONFIG`)                                                       | every cache connection of the process |
| `eager` of its options: `.configure({ eager })`, or `CACHE_{DRIVER}_EAGER` when it reads its config | that connection                       |
| the driver's default (`static defaultEager`)                                                        | off; on for the memory cache          |

`CACHE_EAGER=true` makes operations open every cache at start without a code change;
`CACHE_EAGER=false` leaves every one, the memory cache too, for its first command.
`connection.$leyyo.isEager()` tells what was decided. The drivers built on the cache drivers (the
Redis drivers of search, pubsub, timeseries and vector, the BullMQ driver of queue) take `eager`
too: their own `{FORK}_EAGER` key works, and `CACHE_REDIS_EAGER` / `CACHE_IOREDIS_EAGER` reach
them through the fallback of their config. `CACHE_EAGER` reaches only the cache pool.

## Optional connections

Every connection is required, caches too: an eager one that cannot open at bootstrap stops the
start, and one that opens on its first command fails that command. A cache the application can
run without says so where it is defined:

```ts
CacheRedis.configure(CACHE_REDIS_CONFIG).optional();
```

When it cannot open, it is logged once as down (`connections` of `@leyyo/core`) and tried again
in the background (it is back once it answers a `ping`); its operations fail at once with
`CacheUnavailableError` (`op` is the method, e.g. `get`) until it is back, logged once too. An
operation that fails with `CacheUnavailableError` (a lost connection) marks it down the same way;
a command that runs out of its time fails with `CacheTimeoutError` (504), and a server that
answers with an error (`CacheQuotaError`, `CacheConflictError`, `CacheServerError`) leaves it up
too. Its health check shows `required: false`, and `usedBy` lists the classes that use it
(the repositories of `@leyyo/entity` tell it).

A `connect()` while another is in flight (a probe that runs while the start still opens it)
shares that open; `close()` waits for it and closes what it opened, so a shutdown during a probe
leaves no client behind. A connection that fails to close at shutdown is logged as a warning
with its name; the others still close.

## Commands the cache has no method for

`runRaw(op, work, onLate?)` runs a command of the driver's library (a script, a `PUBLISH`) as the cache
runs its own: `work` gets the client, the call ends within `commandTimeoutMs` with `CacheTimeoutError`, its
failures become the errors of the cache and tell the state of the connection, and `onLate` gets an answer that
came too late, e.g. to undo it (cache-t239). A command sent on `.native` itself has none of this:

```ts
const done = await redis.runRaw('refund', (client) => client.eval(SCRIPT, { keys: [key] }));
```

## Health and metrics

`CacheHost` gives every connection a non-critical health check, `cache-<name>` (`ping`), through
`healthChecks` of `@leyyo/core`, and `cacheMetrics` measures the requests through `metricFactory`
of `@leyyo/core`:

| Metric                             | Labels                       |
| ---------------------------------- | ---------------------------- |
| `cache_requests_total`             | `connection`, `op`, `result` |
| `cache_operation_duration_seconds` | `connection`, `op`           |

| `op`       | Methods                                                                           |
| ---------- | --------------------------------------------------------------------------------- |
| `get`      | `get`, `members` (an empty set is a `miss`)                                       |
| `get-many` | `getMany`                                                                         |
| `set`      | `set`, `setMany`, `setIfAbsent`, `setIfNewer`, `addToSet`, `addRefs`, `setLinked` |
| `delete`   | `delete`, `deleteIfEqual`, `retire`, `purge`, `deleteByPrefix`                    |

`result` is `hit` or `miss` for reads, `ok` for writes and `error` for a failure; `get-many` counts
its keys, every other request counts once. `ping` is not measured. The checks run and the
metrics reach the metrics endpoint once the application imports `@leyyo/app-infra`, which plugs
into these contracts; without it nothing is checked or measured.

## Hooks

An application that keeps a registry of its sources (or any other listener) attaches hooks to the
pool; they are told when a cache connection opens and closes:

```ts
cache.hook({ opened: (e) => registry.add(e), closed: (e) => registry.remove(e) });
cache.hook(transport, { digestKey: { id: 'k1', secret: hookKey } }); // a HookTransport
```

`opened` (`SourceOpened`) carries the area (`cache`), the driver (`tech`, its class), the name, how
it was configured (options or a config, its section and where each key came from), the resolved
options and whether `.native(...)` was given; `closed` (`SourceClosed`) carries how long it was
open. A field marked `@Secret()` in the driver's config (the Redis URL, which may hold a password)
goes out as an HMAC digest with the hook's `digestKey`, and is left out without one; objects only
code gives are left out too. A transport sends them on `cache.opened` and `cache.closed`. Hooks
never delay or fail the cache connection (cache-t179, test-t32); nothing is built while none is
attached (test-t31). The contract is in `docs/hooks.md` of leyyo/common-mono.

A hook is attached at three levels:

| Level          | Call                                                            | Reaches                      |
| -------------- | --------------------------------------------------------------- | ---------------------------- |
| every source   | `sourceHooks.hook(h, { override? })` of `@leyyo/core`           | every connection, any area   |
| the cache area | `cache.hook(h, { override? })`                                  | every connection of the area |
| one connection | `CacheRedis.create('sessions').configure(...).hook(h).attach()` | that connection only         |

A connection without hooks of its own sends to the defaults (every source, then the area). A
connection with hooks of its own sends only to them; a default attached with `override: true` takes
its events anyway, and its own hooks are skipped then. `.hook(...)` may be called several times on a
setup, each call adding a hook. The precedence is in section 1.1 of `docs/hooks.md` of
leyyo/common-mono.

<!-- lists:start -->

## Environment variables

| Key           | Type                 | Default    | Secret | Aliases |
| ------------- | -------------------- | ---------- | ------ | ------- |
| `CACHE_EAGER` | boolean \| undefined | (optional) |        |         |

`CacheConfig` (`CACHE_CONFIG`): `true` opens every cache connection at start, `false` leaves every one for its first command; it wins over the `eager` of each connection.

## Errors

The error classes the package defines.

| Error                   | Status | Extends                   | Message                                                                              |
| ----------------------- | ------ | ------------------------- | ------------------------------------------------------------------------------------ |
| `CacheConflictError`    | 409    | `ConflictError`           | Cache {{connection}} could not write a key that other writers kept changing ({{op}}) |
| `CacheQuotaError`       | 429    | `TooManyRequestsError`    | Cache {{connection}} refused the command: a limit was reached ({{op}})               |
| `CacheServerError`      | 500    | `BaseError`               | Cache {{connection}} refused the command ({{op}})                                    |
| `CacheTimeoutError`     | 504    | `GatewayTimeoutError`     | Cache {{connection}} did not answer in {{timeoutMs}} ms ({{op}})                     |
| `CacheUnavailableError` | 503    | `ServiceUnavailableError` | Cache {{connection}} is unavailable ({{op}})                                         |

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                  | Message                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `leyyo.cache.duplicate-name`          | A cache connection of this name is already attached                                     |
| `leyyo.cache.eager-request`           | \<driver> (\<name>) opens a client per request and cannot open at start (\<given>)      |
| `leyyo.cache.invalid-command-timeout` | A cache command timeout is a whole number of milliseconds from 0 to 2147483647          |
| `leyyo.cache.invalid-key`             | A cache key is not empty                                                                |
| `leyyo.cache.invalid-name`            | A cache connection name is kebab-case                                                   |
| `leyyo.cache.invalid-prefix`          | A cache prefix is not empty and has no trailing colon; without a service name, give one |
| `leyyo.cache.invalid-revision`        | A cache revision is a non-negative integer                                              |
| `leyyo.cache.invalid-ttl`             | A cache TTL is a positive integer of seconds                                            |
| `leyyo.cache.missing-options`         | A cache setup needs .configure(...) before .attach()                                    |
| `leyyo.cache.not-found`               | No cache connection of this name                                                        |
| `leyyo.cache.reserved-value`          | A cache value does not start with \x01                                                  |
| `leyyo.cache.scan-unsupported`        | The keys of this cache connection cannot be listed / The driver has no SCAN             |
| `leyyo.cache.topology-repeated`       | The topology is set once                                                                |
| `leyyo.cache.unsupported-scope`       | \<driver> (\<name>) does not run with the connection scope \<scope>                     |

## Literals

| Type                   | List                        | Values                           |
| ---------------------- | --------------------------- | -------------------------------- |
| `CacheConnectionScope` | `CacheConnectionScopeItems` | `process`, `request`             |
| `CacheTopology`        | `CacheTopologyItems`        | `standalone`, `cluster`, `proxy` |

<!-- lists:end -->
