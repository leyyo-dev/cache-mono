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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cache-ioredis

The Redis driver of the Leyyo cache, through ioredis. It is the only package that installs
`ioredis`; applications import `Redis` from here when they need it. It does what
`@leyyo/cache-redis` does, for applications that already use ioredis (Sentinel, its reconnect
strategy, its options).

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-ioredis
```

```ts
import { CACHE_IOREDIS_CONFIG, CacheIoredis } from '@leyyo/cache-ioredis';

CacheIoredis.create().configure(CACHE_IOREDIS_CONFIG).attach(); // CACHE_IOREDIS_URL, _PREFIX
CacheIoredis.create('sessions')
  .configure({ url: sessionsUrl, prefix: 'auth' })
  .native({ sentinels, name: 'mymaster' }) // the options of ioredis
  .attach();
```

| Key                    | Field                                               |
| ---------------------- | --------------------------------------------------- |
| `CACHE_IOREDIS_URL`    | `url`, `redis://user:password@host:6379/0` (secret) |
| `CACHE_IOREDIS_PREFIX` | `prefix`; the service name when missing             |

- Its keys are not `CACHE_REDIS_*`, so both Redis drivers can be loaded in one process. The URL is a
  secret, so it has no alias.
- `.native(...)` takes the options of ioredis as they are. Leyyo sets `lazyConnect` (the connection
  opens at bootstrap), `enableOfflineQueue: false` and `keyPrefix` (the prefix comes from the
  options); given ones are ignored with a warning.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`. ioredis reconnects on its own.
- Redis Cluster is not supported yet: the value and its revision live in two keys.
