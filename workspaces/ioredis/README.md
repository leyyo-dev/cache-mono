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
IoRedisCache.create('main').attach(); // IOREDIS_URL
IoRedisCache.create('sessions').ioredis({ url: sessionsUrl }).cache({ prefix: 'auth' }).attach();
```

- `IOREDIS_URL` (`IoRedisConfig`, a secret) is read when the connection opens, unless
  `.ioredis({ url })` gives one. It is not `REDIS_URL`, so both Redis drivers can be loaded in one
  process.
- The other options of `.ioredis(...)` go to ioredis as they are. Leyyo sets `lazyConnect` (the
  connection opens at bootstrap), `enableOfflineQueue: false` and `keyPrefix` (the prefix comes from
  `.cache({ prefix })`); given ones are ignored with a warning.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`. ioredis reconnects on its own.
- Redis Cluster is not supported yet: the value and its revision live in two keys.
