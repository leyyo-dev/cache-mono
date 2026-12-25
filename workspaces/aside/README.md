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

                   ░██       ░██
                             ░██
 ░██████  ░███████ ░██ ░████████ ░███████
      ░██░██       ░██░██    ░██░██    ░██
 ░███████ ░███████ ░██░██    ░██░█████████
░██   ░██       ░██░██░██   ░███░██
 ░█████░██░███████ ░██ ░█████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 cache-aside
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/cache-aside

Cache-aside with negative entries over a Leyyo cache connection, for any kind of value: the
records of a store, the answers of another service, anything loaded by an id. It follows the
leyyo `cas` rule, so an application does not write it again.

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-aside
```

## Use

Make one `CacheAside` per kind of value, with its name, its loaders and its TTLs; then read and
forget by id only:

```ts
import { CacheAside } from '@leyyo/cache-aside';

const bikes = new CacheAside<Bike>({
  name: 'bike', // a value is kept under <prefix>:bike:@:{<id>}
  load: (id) => bikeStore.find(id),
  loadMany: (ids) => bikeStore.findMany(ids), // optional
  idOf: (p) => p.id,
  // optional secondary keys: how to load by each, and the key of a value
  links: { code: { load: (code) => bikeStore.findByCode(code), keyOf: (p) => p.code } },
  ttlSeconds: 600, // the default
  missingTtlSeconds: 300, // the default
  clockSkewMs: 1000, // the default: how far the clocks of two pods may be apart
  cache: 'main', // the default connection
});

await bikes.read('42');
await bikes.readMany(['42', '43']);
await bikes.readBy('code', 'ABC-1');

// after any write of the source (an insert too), by id only
await bikes.forget(['42']);
```

- A read takes the cache first, then its entry of "not found", then the loader, and keeps what
  the loader answered: the value for `ttlSeconds`, "not found" for `missingTtlSeconds`, so a
  missing id never reaches the source again and again (cache-t20). Values are kept as tagged JSON
  (`cacheAsideCodec`): a `Date` and a `bigint` come back as they were. `serialize` / `deserialize`
  of the options replace it; their text never starts with `!`, the mark of "not found" (cache-t29).
- Reads of one id at the same time in the process call the loader once and share its answer and
  its error. `readMany` asks the cache once and calls `loadMany` once for the rest.
- `flightScope: 'request'` shares a load only among the reads of one call (its `asl` context and
  the forks of it), for a runtime where a promise of another request may not be awaited (Cloudflare
  Workers): two requests load the id once each. A `forget` there cannot drop the loads of other
  calls, so a load during which any `forget` came is answered but not kept locally (cache-t202).
  Outside a call it is the default, `process`.
- `forget` is the invalidation of every write (update, delete, insert, upsert): a value and its
  entry of "not found" share the key. It is by id only. It retires the key with the time of the call
  (`retire`), and every load writes with the time it started (`setIfNewer`), so a load that began
  before the write never puts the old value back; a read after `forget` starts its own load instead
  of joining the one that runs (cache-t28). The same holds for a load by a secondary key (`readBy`):
  it writes with the time it started, and `forget` leaves every running `readBy` behind, so the next
  one loads again. With links, `forget` also moves the mark `bike:!` to the time of the call (see
  below). A cache that fails when `forget` runs is logged as a warning.
  **Behaviour change (2026-12-25):** its ids (10,000 at most) are retired in the background once the cache answers,
  tried every 1 to 30 seconds until their entries ended with their TTL (cache-t241); before, the old value stayed
  for the whole TTL. They are kept in the memory of the pod: a restart loses them.
- **Behaviour change (2026-12-25):** `forget` retires the shared cache first, then clears the local layers and tells
  the other pods. The other way round, a read during the broadcast put the old value back into the local layer
  for its whole TTL (cache-t240).
- The times are the wall clock of each pod, so `forget` retires with its time plus `clockSkewMs`
  (1000 by default): a load that began before it on a pod whose clock runs ahead by up to that
  much still cannot put the old value back. The cost: a load that starts within `clockSkewMs`
  after a `forget` is answered but not kept, so that key is loaded on every read for that long.
  The limit: with clocks further apart than `clockSkewMs`, such a load wins over the `forget`, and
  the old value stays until its TTL or the next `forget`. Keep the pods on NTP, and raise
  `clockSkewMs` where their clocks drift more.
- Two kinds of keys serve the links: a link (`bike:#code:ABC => <prefix>:bike:@:{42}`, the
  full key of the value, one per secondary key)
  and the reference of the id (`bike:$:{42} => [its links]`). `forget` by id reads the
  reference and drops the links with the value, so a code that changed leads nowhere at once.
  The reference holds full keys. On Redis each step is one atomic script of `@leyyo/cache`:
  `readBy` follows the link to the value (`follow`, which drops a link whose value is gone), a
  load writes the value, its link and the reference together (`setLinked`; the reference holds
  the links only), and `forget`
  removes them (`purge`).
- A secondary key the loader answers "not found" for is kept as an entry of "not found" of the link
  (`bike:!code:ABC => !<time>`, the time its load started) for `missingTtlSeconds`, so a missing
  code never reaches the source again and again; reads of one key at the same time in the process
  call the loader once, and a failing loader keeps nothing (cache-t145). A key cannot tell which id
  it would lead to, so every `forget` of a cache-aside with links writes the mark `bike:!` with the
  time of the call (the highest time wins, also across pods), and an entry of "not found" of a link
  older than the mark is a miss: a record inserted a moment ago, by another pod too, is found by its
  code at once, as long as the insert is followed by `forget` of its id.
- A link whose value no longer has its key (its reference lost while the cache was down) is
  dropped at the next read and loaded again.
- An unavailable cache, a command that runs out of its time (`CacheTimeoutError`, 2 s by
  default, `commandTimeoutMs` of the connection), a limit of the server (`CacheQuotaError`), a
  refused command (`CacheServerError`) or a lost write race (`CacheConflictError`) only costs a
  load: nothing is logged per call, the connection tells when it is lost and when it is back. A
  failing loader keeps nothing, also one that throws before it returns a promise; the next read
  tries the source again.

## In the process, and on every pod

`local` adds a layer in the process in front of the cache: at most `maxEntries` ids, values and
"not found" alike, with the same TTLs; the least recently read leaves first, and a read it answers
reaches no cache server. `cache: false` keeps values only there, for an application without a
cache server (an SDK inside other services).

A local copy is a copy per pod, so `forget` on one pod must reach the others. `broadcast` gives the
topic and how to publish on it; `forget` publishes the ids, and every pod hears the topic through
the hub of `@leyyo/core` (broadcast mode) and drops them:

```ts
const snapshots = new CacheAside<Snapshot>({
  name: 'iam-snapshot',
  load: (key) => iam.snapshot(key),
  cache: false,
  local: { maxEntries: 10_000 },
  broadcast: {
    topic: 'iam.snapshot-forgotten',
    publish: (topic, data) => brokers.get().publish(topic, { data }),
  },
});
hub.useTopics(brokerHubTopics('main')); // once, by the application
await snapshots.forget([`${org}:${user}`]); // this pod at once, the others when they hear it
```

- A `forget` during a load keeps that load's answer out of the local layer; the next read loads
  again. A read of the cache server that a `forget` overtakes answers the value it brought but
  never keeps it in the local layer either; the next read asks the cache again (cache-t166).
- A publish that fails is logged; the other pods keep their copies until their TTL.
- `broadcast` needs `local` (a cache server is shared already), and links need a cache.
- A cache-aside made for a while (a test, one per tenant) calls `close()` when it is done: it
  stops hearing the topic and empties its local layer.

## On service methods: `@Cacheable` and `@CacheEvict`

The same cache-aside on any async method of a class, Spring's way:

```ts
class RateService {
  @Cacheable({ name: 'fx-rate', ttlSeconds: 300 })
  async rate(pair: string): Promise<FxRate | undefined> {
    return this.remote.rate(pair);
  }

  @CacheEvict({ name: 'fx-rate' }) // drops `pair` once the write succeeded
  async setRate(pair: string, rate: FxRate): Promise<void> {
    await this.store.save(pair, rate);
  }

  // The answer depends on the caller's tenant: its value is part of the key.
  @Cacheable({ name: 'price', context: [tenant.tokens.id], key: (sku, currency) => `${sku}:${currency}` })
  async price(sku: string, currency: string): Promise<Price> { ... }
}
```

- The key is the one string or number argument, `-` without arguments, or `key` for any other
  method; `@CacheEvict` drops its first argument unless `key` says otherwise.
- `context` names fields of the call's context (`asl`) the answer depends on beside its arguments:
  the tenant, the caller's language, the user. Their values are part of the key, so callers of
  another tenant never get each other's values; a field marked `pii` goes in as a hash (SHA-256),
  never as it is (cache-t43, cache-t45). `@CacheEvict` drops the entry of the caller's context.
- **A multi-tenant application sets its tenant once**, at the start, before the first call of a
  `@Cacheable` method: `cacheableDefaults.context([shopCtx.tokens.tenantId])`. Every `@Cacheable`
  without its own `context` then keys its values (and `@CacheEvict` its drops) by those fields,
  so a method that forgets `context` never serves one tenant's answer to another (cache-t236). A
  method's own `context` wins; `context: []` shares its values across every tenant on purpose,
  for answers that depend on no tenant (cache-t237). Without `cacheableDefaults` a method
  without `context` shares its values across every context, as before (cache-t235). Leyyo has
  no tenant field of its own (an application defines it with `defineAslRules`), so the cache
  cannot find it by itself; setting it after a `@Cacheable` was called is a developer error,
  since the keys made before had no tenant (cache-t238).
- Methods that share a name share their values, so their TTLs, connection and context fields
  are one; calls of one key at the same time run the method once.
- `@CacheEvict` builds its key from the options of the `@Cacheable` of its name, so it drops the
  key from the shared cache also on a pod that never read the name (cache-t151). A name no
  `@Cacheable` of the process has is a developer error. A local layer (`local` of `CacheAside`) of
  another pod is not reached; give the cache-aside a `broadcast` for that.

## Developer errors

| Key                                         | When                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `leyyo.cache.aside.invalid-name`            | the name or a link name is not kebab-case                                   |
| `leyyo.cache.aside.invalid-ttl`             | a TTL is not a whole number of seconds, 1 or more                           |
| `leyyo.cache.aside.invalid-clock-skew`      | `clockSkewMs` is not a whole number of milliseconds, 0 or more              |
| `leyyo.cache.aside.no-id-of`                | links are given without `idOf`                                              |
| `leyyo.cache.aside.unknown-link`            | `readBy` names a link not given                                             |
| `leyyo.cache.aside.reserved-value`          | `serialize` returned a text starting with `!`                               |
| `leyyo.cache.aside.invalid-local`           | `local.maxEntries` is not a whole number, 1 or more                         |
| `leyyo.cache.aside.no-store`                | `cache: false` without `local`                                              |
| `leyyo.cache.aside.links-need-cache`        | links with `cache: false`                                                   |
| `leyyo.cache.aside.broadcast-without-local` | `broadcast` without `local`                                                 |
| `leyyo.cache.aside.no-key`                  | a cached method has other arguments than one string or number, and no `key` |
| `leyyo.cache.aside.not-async`               | a method of `@Cacheable` or `@CacheEvict` returns no promise                |
| `leyyo.cache.aside.cacheable-conflict`      | two `@Cacheable` of one name differ in TTLs, connection or context          |
| `leyyo.cache.aside.evict-unknown`           | `@CacheEvict` names no `@Cacheable` of the process                          |
| `leyyo.cache.aside.defaults-late`           | `cacheableDefaults.context(...)` after a `@Cacheable` was called            |
