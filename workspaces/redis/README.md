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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cache-redis

The Redis driver of the Leyyo cache, through node-redis. It is the only package that installs
`redis`; applications import `createClient` from here when they need it.

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-redis
```

```ts
import { CACHE_REDIS_CONFIG, CacheRedis } from '@leyyo/cache-redis';

CacheRedis.create().configure(CACHE_REDIS_CONFIG).attach(); // CACHE_REDIS_URL, CACHE_REDIS_PREFIX
CacheRedis.create('sessions').configure({ url: sessionsUrl, prefix: 'auth' }).attach(); // options
```

| Key                  | Field                                               |
| -------------------- | --------------------------------------------------- |
| `CACHE_REDIS_URL`    | `url`, `redis://user:password@host:6379/0` (secret) |
| `CACHE_REDIS_PREFIX` | `prefix`; the service name when missing             |

- The URL is a secret (it may hold a password), so it has no alias; node-redis reads no variable of
  its own. A connection named `sessions` reads `CACHE_REDIS_SESSIONS_*`.
- `.native(...)` takes the options of node-redis's `createClient`; the URL of the options wins and
  Leyyo sets `disableOfflineQueue`.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`.
- Redis Cluster is not supported yet.
