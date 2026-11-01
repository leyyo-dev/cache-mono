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
RedisCache.create('main').attach(); // REDIS_URL
RedisCache.create('sessions').redis({ url: sessionsUrl }).cache({ prefix: 'auth' }).attach();
```

- `REDIS_URL` (`RedisConfig`, a secret) is read when the connection opens, unless `.redis({ url })`
  gives one.
- Commands fail at once while the connection is down; the driver turns them into
  `CacheUnavailableError`.
- Redis Cluster is not supported yet.
