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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Common interfaces and adapters for cache services._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/cache-mono

Caches of the Leyyo platform for Node.js: the cache base, its drivers and cache-aside over them. A connection is named,
opens on its first command (at bootstrap when it is eager) and closes at shutdown; every write carries a TTL, keys start with the service
name, and a write guarded by a revision keeps an old record from replacing a newer one. Each
workspace versions on its own.

| Workspace                                                                           | Package                                                                          | What it is                                                                          |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/base)           | [`@leyyo/cache`](https://www.npmjs.com/package/@leyyo/cache)                     | the cache base and a memory cache                                                   |
| [testing](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/testing)     | [`@leyyo/cache-testing`](https://www.npmjs.com/package/@leyyo/cache-testing)     | the shared driver tests, on Vitest; a dev dependency of tests only                  |
| [redis](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/redis)         | [`@leyyo/cache-redis`](https://www.npmjs.com/package/@leyyo/cache-redis)         | the Redis driver, through node-redis                                                |
| [ioredis](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/ioredis)     | [`@leyyo/cache-ioredis`](https://www.npmjs.com/package/@leyyo/cache-ioredis)     | the Redis driver, through ioredis                                                   |
| [memcached](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/memcached) | [`@leyyo/cache-memcached`](https://www.npmjs.com/package/@leyyo/cache-memcached) | the Memcached driver, through memcache-client                                       |
| [upstash](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/upstash)     | [`@leyyo/cache-upstash`](https://www.npmjs.com/package/@leyyo/cache-upstash)     | the Upstash Redis driver, over its REST API (`@upstash/redis`)                      |
| [aside](https://github.com/leyyo-dev/cache-mono/tree/main/workspaces/aside)         | [`@leyyo/cache-aside`](https://www.npmjs.com/package/@leyyo/cache-aside)         | cache-aside with negative entries over any cache driver, one load per key at a time |

A driver loads its library (node-redis, ioredis, memcache-client) only when its connection opens,
and re-exports it only from its `/sdk` entry (`@leyyo/cache-redis/sdk`, ...), never from its main
one (cache-t158, cache-t176, cache-t177, cache-t178).

## Commands

| Command                    | What it does                                                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                                                                                                          |
| `npm run build`            | builds every workspace into its `dist/`                                                                                                                    |
| `npm test`                 | runs the tests; each driver suite runs only when its server is set (`CACHE_REDIS_URL`, `CACHE_IOREDIS_URL`, `CACHE_MEMCACHED_SERVER`, `CACHE_UPSTASH_URL`) |
| `npm run test:dist`        | runs the tests against the built `dist/` output                                                                                                            |
| `npm run fix`              | formats and fixes lint problems                                                                                                                            |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed                                                                                     |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks                                                                                     |
