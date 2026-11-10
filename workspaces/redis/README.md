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

CacheRedis.configure(CACHE_REDIS_CONFIG); // CACHE_REDIS_URL, CACHE_REDIS_PREFIX
CacheRedis.named('sessions').configure({ url: sessionsUrl, prefix: 'auth' }); // options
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
- A lost connection is logged once (`cache connection lost, reconnecting`) and once when it is
  back (`cache connection is back`), never per failed try or per command. Calls made on the
  client of `.native` are the application's own: it handles and logs their failures.
- Redis Cluster is not supported yet.

<!-- lists:start -->

## Environment variables

| Key                  | Type              | Default    | Secret | Aliases |
| -------------------- | ----------------- | ---------- | ------ | ------- |
| `CACHE_REDIS_URL`    | text              | (required) | secret |         |
| `CACHE_REDIS_PREFIX` | text \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                   | Message                                               |
| ---------------------- | ----------------------------------------------------- |
| `leyyo.cache.not-open` | The Redis client exists once the connection is opened |

## Literals

The package defines no literals.

<!-- lists:end -->
