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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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

const products = new CacheAside<Product>({
  name: 'product', // a value is kept under <prefix>:product:@:{<id>}
  load: (id) => productStore.find(id),
  loadMany: (ids) => productStore.findMany(ids), // optional
  idOf: (p) => p.id,
  // optional secondary keys: how to load by each, and the key of a value
  links: { code: { load: (code) => productStore.findByCode(code), keyOf: (p) => p.code } },
  ttlSeconds: 600, // the default
  missingTtlSeconds: 300, // the default
  cache: 'main', // the default connection
});

await products.read('42');
await products.readMany(['42', '43']);
await products.readBy('code', 'ABC-1');

// after any write of the source (an insert too), by id only
await products.forget(['42']);
```

- A read takes the cache first, then its entry of "not found", then the loader, and keeps what
  the loader answered: the value for `ttlSeconds`, "not found" for `missingTtlSeconds`, so a
  missing id never reaches the source again and again. Values are kept as tagged JSON
  (`cacheAsideCodec`): a `Date` and a `bigint` come back as they were. `serialize` / `deserialize`
  of the options replace it; their text never starts with `!`, the mark of "not found".
- Reads of one id at the same time in the process call the loader once and share its answer and
  its error. `readMany` asks the cache once and calls `loadMany` once for the rest.
- `forget` is the invalidation of every write (update, delete, insert, upsert): a value and its
  entry of "not found" share the key. It is by id only. It retires the key with the time of the
  call (`retire`), and every load writes with the time it started (`setIfNewer`), so a load that
  began before the write never puts the old value back; a read after `forget` starts its own load
  instead of joining the one that runs. The same holds for a load by a secondary key (`readBy`):
  it writes with the time it started, and `forget` leaves every running `readBy` behind, so the
  next one loads again. A cache that fails when `forget` runs is logged as a warning; its entries
  end with their TTL.
- Two kinds of keys serve the links: a link (`product:#code:ABC => <prefix>:product:@:{42}`, the
  full key of the value, one per secondary key)
  and the reference of the id (`product:$:{42} => [its links]`). `forget` by id reads the
  reference and drops the links with the value, so a code that changed leads nowhere at once.
  The reference holds full keys. On Redis each step is one atomic script of `@leyyo/cache`:
  `readBy` follows the link to the value (`follow`, which drops a link whose value is gone), a
  load writes the value, its link and the reference together (`setLinked`; the reference holds
  the links only), and `forget`
  removes them (`purge`).
- A link has no entry of "not found": a record added a moment ago, by another pod too, is found
  by its code at once. A link whose value no longer has its key (its reference lost while the
  cache was down) is dropped at the next read and loaded again.
- An unavailable cache, a command that runs out of its time (`CacheTimeoutError`, 2 s by
  default, `commandTimeoutMs` of the connection), a limit of the server (`CacheQuotaError`), a
  refused command (`CacheServerError`) or a lost write race (`CacheConflictError`) only costs a
  load: nothing is logged per call, the connection tells when it is lost and when it is back. A
  failing loader keeps nothing, also one that throws before it returns a promise; the next read
  tries the source again.

## Developer errors

| Key                                | When                                              |
| ---------------------------------- | ------------------------------------------------- |
| `leyyo.cache.aside.invalid-name`   | the name or a link name is not kebab-case         |
| `leyyo.cache.aside.invalid-ttl`    | a TTL is not a whole number of seconds, 1 or more |
| `leyyo.cache.aside.no-id-of`       | links are given without `idOf`                    |
| `leyyo.cache.aside.unknown-link`   | `readBy` names a link not given                   |
| `leyyo.cache.aside.reserved-value` | `serialize` returned a text starting with `!`     |
