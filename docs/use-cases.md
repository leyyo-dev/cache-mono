# Use cases

The reasons behind the features of leyyo/cache-mono, written down so the examples, the tutorials
and the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation a team meets, what a NestJS team does about it
today, what Leyyo offers, and what it brings. The rules behind them are the leyyo `cas` rule
(cache-aside with negative caching) and `dsr` (data sources).

## Every write has a TTL, every key the service's prefix

**Situation.** A value written with `SET` and given its TTL by a second call lives forever when the
process dies in between. Two services writing `user:42` into the same Redis overwrite each other.

**In NestJS.** `@nestjs/cache-manager` (cache-manager on Keyv) sets a TTL per call or a default,
and Keyv has a namespace option. It is a good fit for simple caching; the prefix convention and
the checks are the team's.

**What Leyyo offers.** `set` and `setMany` take the TTL in seconds and write it in the same
command; every key is `<prefix>:<key>`, the prefix being the service name unless set; a TTL that
is not a positive integer is a developer error.

```ts
CacheRedis.configure(CACHE_REDIS_CONFIG); // `main`, reads CACHE_REDIS_* at bootstrap, opens on first use

await cache.get('main').set('order:1', json, 600);
```

**What it brings.**

- No key without a TTL, and no service reading another's keys by accident.
- The same API on Redis (node-redis or ioredis) and Memcached.

**cache-u8**

## Writes guarded by a revision (2026-11-01)

**Situation.** A read loads a record from the database, a write changes it and clears the cache,
then the slow read puts the old record back. The cache now serves stale data until its TTL ends.

**In NestJS.** cache-manager has no conditional write; the race is usually accepted or solved with
locks by hand.

**What Leyyo offers.** `setIfNewer(key, value, revision, ttl)` writes only when no higher revision
is cached or remembered; `retire(key, revision, ttl)` removes the value and remembers the revision,
so a write of an older one is refused for a while. On Redis both are one script.

```ts
await main.setIfNewer('order:1', json, revision, 600); // refused when a newer revision is cached
await main.retire('order:1', revision, 600); // after the record changed in the store
```

**What it brings.**

- A read that started before a write can never put the old value back.
- leyyo/entity-mono's repositories and lookup caches build on it; so does `@leyyo/cache-aside`.

**cache-u9**

## Secondary keys that never lead to the wrong value (2026-11-10)

**Situation.** A bike is cached by id and by code. When the code changes, the old code's key
still points to the bike, or to nothing, and clearing every key of a record means knowing all
of them.

**In NestJS.** Hand-written key sets per record, cleared with several commands that are not atomic.

**What Leyyo offers.** A link holds the full key of the value; a reference set holds a record's
links. `setLinked` writes the value, its links and the reference together, `follow` reads a link
and drops it when its value is gone, `purge` removes references with their keys. Each is one
atomic script on Redis.

**What it brings.**

- Clearing a record by id also clears the links of its old values.
- A link whose value is gone is dropped on the next read.

**cache-u10**

## Cache-aside for any value, done once (2026-11-01, `cas` rule)

**Situation.** Every service writes the same cache-aside code: read the cache, read the database,
write the cache. Most forget the hard parts: a missing id hammered again and again (cache
penetration), a hundred requests missing one key at once (a stampede), and the stale write above.

**In NestJS.** cache-manager's `wrap` joins concurrent loads of one key, which covers single
flight. "Not found" caching, invalidation by id with secondary keys and the stale-write guard are
written by hand.

**What Leyyo offers.** `CacheAside` of `@leyyo/cache-aside`: one per kind of value, with its
loaders and TTLs (10 and 5 minutes by default, as the `cas` rule says).

```ts
const bikes = new CacheAside<Bike>({
  name: 'bike',
  load: (id) => bikeStore.find(id),
  idOf: (p) => p.id,
  links: { code: { load: (code) => bikeStore.findByCode(code), keyOf: (p) => p.code } },
});

await bikes.read('42');
await bikes.readBy('code', 'ABC-1');
await bikes.forget(['42']); // after any write of the source, an insert too
```

**What it brings.**

- Negative caching, single flight per process, and loads that never overwrite a newer `forget`.
- `Date` and `bigint` values come back as they went in (`cacheAsideCodec`).
- A failing loader keeps nothing; the next read tries the source again.
- A missing secondary key is cached too, and still a record inserted a moment ago, on another pod
  too, is found by its code at once.

**Why it is shaped this way.** A secondary key cannot tell which id it would lead to, so no
`forget` by id can find its entry of "not found". Instead every `forget` of a cache-aside with
links moves one mark (`<name>:!`) to its time, and an entry of "not found" of a link older than
the mark is a miss: one extra key read per `readBy`, and after a write every missing code is asked
again once.

**Edge case: pods whose clocks disagree (2026-11-25).** A revision is the wall clock of the pod
that writes it. A pod whose clock runs ahead would start its loads "later" than another pod's
`forget` that really came after them, and put the old value back. So `forget` retires with its
time plus `clockSkewMs` (1000 ms by default): within that skew the old value stays out, at the cost
of loads that start within that time after a `forget` not being kept. A counter on the cache
server instead of the clocks would need a new key and change the revisions every running pod
writes; a bound keeps the store as it is. Clocks further apart than the bound still let an old
value back until its TTL.

**cache-u11** cache-t145, cache-t146, cache-t147

## A cache failure is a miss, and busy is not down (2026-11-15)

**Situation.** Redis restarts, a command hangs on a socket lost without a reset (about 15 minutes
until the system gives up), or the server answers `OOM`. A cache should slow the service, never
break it, and a busy moment should not mark it down.

**In NestJS.** cache-manager passes the store's errors through; whether a Redis error fails the
request is decided per call site.

**What Leyyo offers.** Errors of every driver come out as `CacheUnavailableError` (503, the only
one that marks a connection down), `CacheTimeoutError` (504), `CacheQuotaError` (429),
`CacheConflictError` (409) and `CacheServerError`. Every command is bounded (`commandTimeoutMs`,
2 s); after a timeout the Redis client of a single server is replaced. `.optional()` lets the
application start without the cache.

**What it brings.**

- cache-aside reads any failure as a miss, with nothing logged per call.
- A hung socket costs 2 seconds, not 15 minutes.
- Callers recognize the failure by class, on Redis and Memcached alike.

**cache-u12**

## Caching a service method: `@Cacheable` (2026-11-18)

**Situation.** An exchange rate, a bike's price or a user's profile is read far more than it
changes, and its source is slow or paid per call. The answer of a price often depends on more than
the arguments: the tenant or the caller's language.

**In NestJS.** `CacheInterceptor` caches whole HTTP answers by URL; a service method needs
`cacheManager.get` / `set` by hand, or a community decorator. Nothing keeps "not found", joins the
calls of one key, or keeps a tenant's value from reaching another tenant: the key is the
developer's to get right.

**What Leyyo offers.** `@Cacheable` and `@CacheEvict` of `@leyyo/cache-aside`, Spring's names on
Leyyo's cache-aside: `@Cacheable({ name: 'fx-rate' }) rate(pair)` and `@CacheEvict({ name:
'fx-rate' }) setRate(pair, rate)`. Beside the arguments, `context` names the fields of the call's
context the answer depends on: `@Cacheable({ name: 'price', context: [tenant.tokens.id] })`.

**What it brings.**

- The `cas` rule on any method: negative entries, one call of the method per key at a time, a
  cache that is down costs a call, never a failure.
- Keys that follow the call's context, so a tenant's or a language's value stays its own;
  personal data in a key is a hash.
- An eviction retires the key, so a read that began before the write cannot put the old value
  back.
- Built on `defineMethodInterceptor` of `@leyyo/core`, like `@Retryable`, `@CircuitBreaker` and
  `@Transactional`.

**cache-u13**

## One server, a Cluster or a proxy, said where it is set up

**Situation.** The same code runs against a single Redis in development, a Redis Cluster in one
environment and Twemproxy in another. Multi-key scripts and `MULTI` break silently on the last two.

**In NestJS.** The Keyv store is chosen per environment; what works on which topology is learned in
production.

**What Leyyo offers.** The setup says `.cluster()` or `.proxy()`; the driver adapts (key by key, a
pipeline instead of `MULTI`, scripts in steps) and checks when it opens that a connection set up as
one server really is one (`leyyo.cache.redis.wrong-topology`).

```ts
CacheRedis.named('sessions').configure({ url: sessionsUrl, prefix: 'auth' }).cluster();
```

**What it brings.**

- A wrong topology fails when the connection opens (at start when it is eager), not in a script
  later.
- `deleteByPrefix` runs only where `SCAN` can see every key (`canScan`); elsewhere entries end with
  their TTL.

**cache-u14**

## A memory cache and a shared suite

**Situation.** Tests of code that caches need a cache with the same semantics, and three drivers
must behave alike.

**In NestJS.** cache-manager's memory store, which has no revision or link semantics.

**What Leyyo offers.** `CacheMemory` of `@leyyo/cache/testing` implements the whole API;
`cacheSuite` (of `@leyyo/cache-testing`) is the tests every driver passes, run when its server is set (`CACHE_REDIS_URL`,
`CACHE_IOREDIS_URL`, `CACHE_MEMCACHED_SERVER`). `cacheDownSuite` is the tests every driver passes
without a server, against a port nobody listens on: `connect`, `ping` and a command fail with
`CacheUnavailableError`, never with an error of the driver's library (cache-t208 to cache-t211; the
base's mapping of `connect` and `close` in cache-t212 to cache-t215).

**What it brings.**

- Unit tests run without Redis, with production semantics.
- A caller that opens a connection itself (`connect()`) catches the same error classes as for a
  command, whatever the driver.

**cache-u15**

## Health, metrics and hooks of every connection

**Situation.** Each cache connection should be in the readiness checks, count hits and misses, and
tell a registry when it opens.

**In NestJS.** `@nestjs/terminus` has no cache indicator; metrics and hooks are written by hand.

**What Leyyo offers.** `CacheHost` registers a health check per connection, `cacheMetrics` counts
`cache_requests_total` (`hit`, `miss`, `ok`, `error`) and `cache_operation_duration_seconds`,
`cache.hook(...)` hears connections open and close, with secrets as digests.

**What it brings.**

- Hit rates per connection and operation without wiring.

**cache-u16**

## A cache that opens on its first command (2026-11-27)

**Situation.** A service attaches a cache it needs only on some paths (a report, an admin page), or
one of several Redis drivers it may use. Opening every connection at start loads every client
library, connects to every server and slows every pod's start (and every cold start), even when
most of them are never used.

**In NestJS.** A Redis client made in a provider's factory is loaded and connects when the module
starts. `lazyConnect` of ioredis delays only the socket; the library is loaded either way, and
which clients connect early is decided per provider by hand.

**What Leyyo offers.** A cache connection opens on its first command: its driver loads its library
then (`await import(...)`), and concurrent first commands share one open. Its config is still read
and checked at start, and its health check is `UP` (idle) until then. `eager: true`,
`CACHE_{DRIVER}_EAGER` or the area's `CACHE_EAGER` (which wins) open it at start; the memory cache
is eager by default. The libraries come from the drivers' `/sdk` entries
(`@leyyo/cache-redis/sdk`, `@leyyo/cache-ioredis/sdk`, `@leyyo/cache-memcached/sdk`). A connection
attached later than the start of `CacheHost` (inside a bootstrap or a ready hook of the application,
or while it runs) joins the same way, nothing to declare: its config is checked, its first command
opens it, an eager one opens at once, and it closes at shutdown (2026-12-23, cache-t216 …
cache-t223).

```ts
CacheRedis.configure(CACHE_REDIS_CONFIG); // read at start, opens on its first command
CacheRedis.named('sessions').configure({ url, prefix: 'auth', eager: true }); // opens at start
// CACHE_EAGER=true: every cache opens at start, without a code change
```

**What it brings.**

- A start that loads and connects only what it uses; a wrong key still stops the start.
- Operations choose per environment, with one key, whether a cache opens at start.
- A wrong secret or a server that is down fails the first command, and the next one tries again.
- `connectionScope` (`process`, `request`) is in the options already, so a driver that opens a
  client per request on an edge runtime comes later without changing the API; the open on the
  first command stays as it is. `request` is only reserved today: every driver runs `process`
  only and refuses it (`leyyo.cache.unsupported-scope`).

**cache-u159** test-t150, test-t151, cache-t155, cache-t156, test-t152, cache-t158

**cache-d162** cache-t160 — `connectionScope: 'request'` on a driver that runs `process` only:
refused at attach, or at start when the options come from a config, never ignored.

**cache-e163** cache-t161 — A driver that lists `request` in its `connectionScopes` runs per
request.

**cache-d164** cache-t161 — `eager` with `connectionScope: 'request'`: refused
(`leyyo.cache.eager-request`), the option at attach, or `CACHE_EAGER=true` at start; never ignored.

## At parity with NestJS

- Get, set and delete with a TTL, and joining concurrent loads of one key (`wrap`): cache-manager
  does the same.
- Redis through node-redis or ioredis (Redis Sentinel with ioredis only), and Memcached: Keyv has
  stores for them.

**cache-u17**
