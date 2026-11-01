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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cache

The cache base of the Leyyo platform for Node.js. A driver (`@leyyo/cache-redis`, ...) creates a
named connection; this package gives every connection the same API, prefixes the keys, checks the
input and turns the driver's failures into `CacheUnavailableError` (503).

```ts
import { cache } from '@leyyo/cache';
import { RedisCache } from '@leyyo/cache-redis';

RedisCache.create('main').attach(); // reads REDIS_URL when it connects at bootstrap

const main = cache.get('main');
await main.set('order:1', json, 600);
await main.setIfNewer('order:1', json, revision, 600); // refused when a newer revision is cached
await main.retire('order:1', revision, 600); // after the record changed in the store
```

| Method                                  | What it does                                             |
| --------------------------------------- | -------------------------------------------------------- |
| `get`, `getMany`                        | values, `undefined` when missing; `getMany` keeps order  |
| `set`, `setMany`                        | values with a TTL in seconds, in one command             |
| `setIfNewer(key, value, revision, ttl)` | writes unless a higher revision is cached or remembered  |
| `retire(key, revision, ttl)`            | removes the value and remembers the revision             |
| `delete(keys)`                          | removes values and their revisions                       |
| `addToSet`, `members`                   | sets of strings, e.g. every key that belongs to a record |
| `ping`                                  | for health checks                                        |

- Keys are `<prefix>:<key>`; the prefix is the service name unless `.cache({ prefix })` sets one.
- Values are strings; serializing is the caller's job.
- `@leyyo/cache/testing` has `MemoryCache` (for tests of code that uses a cache) and `cacheSuite`,
  the tests every driver passes.
