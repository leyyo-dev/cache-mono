# Design

Why leyyo/cache-mono is built the way it is. The READMEs say how to use each package; this file
keeps the decisions and their reasons. leyyo/entity-mono builds its repositories on it (section 13
of its `docs/design.md`).

## 1. Scope

- `@leyyo/cache`: the cache connection of the `cache` area (a data source, the leyyo `dsr` rule):
  strings under keys with a TTL, plus the few atomic steps that cache-aside needs (`setIfNewer`,
  `retire`, `setLinked`, `follow`, `purge`). Drivers: Redis (`redis`, `ioredis`), Upstash Redis over REST (`upstash`, the same scripts), Memcached, and
  `CacheMemory` for tests.
- `@leyyo/cache-aside`: cache-aside with negative entries over any connection, as `CacheAside`
  and as `@Cacheable` / `@CacheEvict` on service methods.
- Out of scope, and why:
  - **A cache as a store.** Redis runs without a disk here (`cas.1.3`): a restart loses
    everything. Anything that must survive is written to its database; the cache holds a copy that
    can always be rebuilt from there. So there is no write-through or write-behind: the write goes
    to the store, then the cache forgets.
  - **Locks, queues, counters.** Locks live in leyyo/lock-mono, jobs in leyyo/queue-mono; a
    counter that matters belongs in a database (`cas.1.3`).
  - **An HTTP response cache** (Nest's `CacheInterceptor`): not built yet (cache-7 of the
    common-mono todo); `@Cacheable` covers the service method behind a route.

## 2. Why cache-aside with negative entries

Every read of a service's own data goes through the cache first (the `cas` rule). Cache-aside
(lazy loading) keeps only what is read, needs no warm-up and fails open: a cache that is down
costs a load, never an answer.

A plain cache-aside lets a missing id reach the store on every read (cache penetration): a
crawler or a client asking for deleted records would keep the database busy. So "not found" is
cached too, for a shorter time (5 minutes against 10 for a value, `cas.1.5`): a record added later
is found when its "not found" ends, and earlier when the insert forgets the key (below).

A value and its entry of "not found" share one key (`<prefix>:<name>:@:{<id>}`, "not found"
written as `!<time>`): one `forget` clears both, whatever the write was (update, delete, insert,
upsert). `cas.1.4` lists which write clears which entry; sharing the key makes that one call, so a
caller cannot pick the wrong one.

## 3. One read per key, and no old value back

- **Single flight** (`cas.1.7`): reads of one key at the same time in a process call the loader
  once and share its answer and its error. A burst of reads after a value expires (a cache
  stampede) costs one store read per pod, not one per request.
- **No old value after a write.** A load that started before a write can finish after it and put
  the old value back for the whole TTL. Two steps prevent it: `forget` retires the key with the
  time of the call (`retire`), and every load writes with the time it started (`setIfNewer`), which
  the cache refuses when the key was retired later. A read after `forget` never joins a load that
  started before it. The order is the shared cache, then the local layers and the broadcast
  (2026-12-25): a read in between would copy the old value into a local layer again.
- **Clocks.** The times are the wall clocks of the pods, so `forget` retires with its time plus
  `clockSkewMs` (1000 by default). The cost is that a load within that time after a `forget` is
  answered but not kept. Revisions of the store would avoid clocks, and leyyo/entity-mono uses them
  (`_revision`); a generic `CacheAside` loads values that have none (the answers of another
  service), so it uses time.
- **Nothing cached when the store is down** (`cas.1.6`): a failing loader keeps nothing, so the
  next read tries the store again instead of answering "not found" for 5 minutes.
- **A failing cache is a miss.** Down, timed out, busy, refused: the read goes to the store and
  nothing is logged per call; the connection reports its own state. Only a developer error stops a
  read.

## 4. Secondary keys

A value read by another unique key (a code, an email) is kept once, under its id; the secondary
key is a link holding the full key of the value (`<name>:#<link>:<key>`), and a reference set of
the id (`<name>:$:{<id>}`) lists its links. `forget` by id reads the reference and drops the links
with the value, so a code that changed leads nowhere at once. Keeping a copy per key would need a
`forget` per key, and the old code of a renamed record would still answer.

- On Redis each step is one script (`follow`, `setLinked`, `purge`), so a reader never sees a link
  without its value or a reference without its links. The id is a hash tag (`{<id>}`), so a value
  and its reference share a slot on a Redis Cluster; links cannot, so there they are followed and
  cleared in steps.
- A secondary key that is "not found" is cached too (`!<link>:<key>`), but it cannot tell which id
  it would lead to, so a `forget` cannot clear it by id. Every `forget` of a cache-aside with links
  moves one mark (`<name>:!`) to its time instead, and an entry of "not found" of a link older than
  the mark is a miss: a record inserted a moment ago is found by its code at once.

## 5. Tiers

- **The shared cache** (Redis, Memcached): one copy for every pod; a `forget` on one pod reaches
  all of them.
- **The local layer** (`local` of `CacheAside`): a bounded LRU in the process, in front of the
  shared cache, for values read very often (IAM snapshots, settings). It saves the round trip, but
  it is a copy per pod, so a `forget` must reach the other pods: `broadcast` publishes the ids on a
  topic, and every pod drops them when it hears it (the hub of `@leyyo/core`, broadcast mode).
  Without `broadcast` the other pods keep their copy until its TTL; that is why `broadcast` is the
  only way to keep a local layer correct across pods, and why it needs `local`.
- **Local only** (`cache: false`): for a package inside other services that has no cache server
  of its own (an SDK); it needs `local`, and links need a cache.

## 6. What `@CacheEvict` reaches

`@Cacheable` and `@CacheEvict` are cache-aside on a method, so they follow the rules above.
`@CacheEvict` builds its key from the options of the `@Cacheable` of its name (its context fields,
its connection), so it drops the key from the shared cache on every pod, also on one that never
read the name. It does not reach the local layer of another pod: that needs a `CacheAside` with
`broadcast`. A name that no `@Cacheable` of the process has is a developer error, so a typo never
evicts nothing in silence.

The key of a method holds the context fields it depends on (the tenant, the language, the user),
so callers of another tenant never share a value; a field marked `pii` goes in as a hash, never in
clear text.

## 7. Keys

Keys break `nam.11.1` on purpose: the marks (`@` a value, `#` a link, `$` a reference, `!` "not
found" and the mark of the last `forget`) keep the kinds apart, and names and ids are encoded, so
a link called `keys` or an id holding `:` never meets another kind. The prefix is the service name
unless set, so services that share a server never meet either.

## 8. Drivers

- Redis does every step atomically with scripts and can scan (`deleteByPrefix`, for a clear asked
  by hand). Behind a proxy (Twemproxy) it cannot scan; on a cluster the hash tags keep a value and
  its reference together.
- Memcached has no sets and no scripts: a key holds one encoded text, and the guarded writes read,
  check and write with CAS, retrying when another writer came first. After 16 lost rounds the write
  gives up (`setIfNewer` keeps the value out, `retire` fails with `CacheConflictError`), and the
  entry ends with its TTL. It cannot scan, so a clear by prefix leaves the keys to their TTL.
- Planned drivers are in `workspaces.md`; a new one comes when a use needs it.

## 9. Errors of the lifecycle calls (2026-12-23, cache-207)

- `connect()` and `close()` map what the driver's library throws with the mapping of the commands
  (`_errorOf` of `CacheBase`): a server that cannot be reached is `CacheUnavailableError`, a reply
  of the server (a refused secret) the class of `errorClassOf`, the driver's own timeout
  `CacheTimeoutError`; an error of the platform (`ConfigLoadError`, a developer error) stays as it
  is. Before, `connect()` gave the library's raw error (ioredis `Connection is closed.`,
  `ECONNREFUSED` of node-redis, memcache-client and the Upstash client), while the first command on
  the same server gave `CacheUnavailableError`: a caller had to know the driver to catch it.
- The mapping lives in the base, which owns the lifecycle (`open` and `shut` are the drivers'), so
  every driver, a later one too, has it without code of its own; `cacheDownSuite` pins it for each
  driver against a closed port.
- A `connect` aborted through its signal ends with the reason of the abort as it is: the caller
  gave that reason and matches on it. Decision of the agent that did cache-207.
- `close()` maps a failing shutdown the same way (op `close`). No driver of the repository lets one
  out today (each drops the connection instead); the mapping is for a driver that does. Decision
  of the agent that did cache-207.

## 10. A connection attached after the host started (2026-12-23, record-39)

- A connection attached after `CacheHost.connect` ran (decided 2026-12-23, record-39, the agent's own
  decision, the same design as `SqlHost` of sql-mono and `RecordStoreHost` of record-mono): the
  host opens what is attached late, instead of the application declaring `before: [CacheHost]` on
  its hook (which works, and stays allowed). Before, such a connection was never registered with
  `connections`, had no health check, was never opened when eager, and its first command failed as
  unavailable. The pool tells the host of every attach through the pool's own watch,
  `cache.$leyyo.watch` (`createAttachWatch` of `@leyyo/core` 2.0.269; since 2026-12-23 it replaces
  the package's own copy of the watch, the host's list of late starts and its "still starting"
  flag, with no change of behaviour; the host watches from the moment it took its
  list until its shutdown hook). The host registers it with `connections` in the attach itself,
  so its first command opens it (`ensureOpen`, one shared open) whichever hook uses it first, and
  gives it its health check; reading its config and `connections.start` (the open of an eager one)
  run in the background. `CacheHost.connectLate`, a hook of `ready` and of `verify` (after every
  ready hook), waits for them and throws the first failure, so a wrong config or an eager required
  one that cannot open fails the start with its own error, never silently. After `verify` nothing
  waits: the failure is logged as an error (`a cache connection attached after the start failed`) and the command fails with it; the next one
  tries again. The shutdown hook closes everything attached, late ones included, and ends the
  watch: one attached after it is not opened. Not covered: a host that is itself first loaded
  inside a hook (a plain `import()` with no static import of `@leyyo/cache` anywhere) has no
  bootstrap hook in that start, so nothing watches. The helper shared by the hosts in
  `@leyyo/core` is still open (record-39 of leyyo/common-mono).

## 11. Redis Sentinel (2026-12-24, cache-224)

Both Redis drivers named Sentinel as supported and neither had run on it. Run on `ly-redis-sentinel`
of leyyo/docker-compose; the choices are decided by proposal (2026-12-24).

- **It is the job of `@leyyo/cache-ioredis`; `@leyyo/cache-redis` refuses it.** node-redis follows a
  failover only with `createSentinel`, a client of another type than `createClient`: its pub/sub,
  its transactions and its leases of connections differ, and `RedisClient` is what the drivers of
  search, vector, timeseries and pubsub are written on. Building it means a third client in this
  driver and a second in four others, for what ioredis has already. So the claim is corrected, and
  the URL of a sentinel, which opened and then failed every command with an unknown command, is a
  developer error (cache-t229). Those four drivers have no Sentinel at all: they cannot take a
  `CacheIoredis`.
- **It stays an option of the library, `.native({ sentinels, name })`**, not options of the package
  with keys of their own. `.cluster()` has none either: it says the topology and takes the URL as
  its first node. Sentinel has about ten options in ioredis (`role`, `natMap`, `sentinelTLS`,
  `sentinelRetryStrategy`, ...), which would be repeated here or split over two places. The cost: the
  addresses come from a config of the application. To look at again when several applications write
  the same config.
- **Leyyo sets what a failover needs** (`IoredisSentinel`): `failoverDetector`,
  `sentinelCommandTimeout` and `enableTLSForSentinelMode`; the README has the reasons and the
  numbers. A given value wins.
- **The transport policy looks at the addresses ioredis opens.** Before, it checked `url`, which
  ioredis ignores with `sentinels`: a loopback `url` let remote sentinels through in plain text
  (cache-t225 failed before the change). The servers are known only when the sentinels name them,
  so their address is checked in `natMap`, the one place where ioredis shows it before it connects;
  a `natMap` of the application is applied first. ioredis passes the other sentinels it is told of
  through the same function without saying which is which, so without verified TLS on both legs
  they are not used (`updateSentinels: false`), unless the connection states a reason.
- **A closed connection is cut after `QUIT`.** ioredis 6.0.0 leaves the connections of its failover
  detector to the sentinels open after `quit()`, which would keep a process alive (cache-t228).
