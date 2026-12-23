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

   ░██                        ░██   ░██
   ░██                        ░██
░████████░███████  ░███████░████████░██░████████  ░████████
   ░██  ░██    ░██░██         ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████ ░███████   ░██   ░██░██    ░██░██    ░██
   ░██  ░██              ░██  ░██   ░██░██    ░██░██   ░███
    ░████░███████  ░███████    ░████░██░██    ░██ ░█████░██
                                                        ░██
                                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 testing
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (test tooling).

# @leyyo/cache-testing

The shared tests of the cache packages, on Vitest: every package built on `@leyyo/cache` runs
them from its own test file against its own connection, so all of them keep the same behaviour.

```bash
npm install --save-dev vitest @leyyo/cache-testing
```

```ts
import { cacheSuite } from '@leyyo/cache-testing';

cacheSuite(1, (prefix) => CacheRedis.create(prefix).configure({ url, prefix }).attach());
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest. The fakes that
need no Vitest (memory drivers and helpers) stay in `@leyyo/cache/testing`.

## Exports

- `cacheSuite`: the behaviour every cache driver must have; it connects and closes the connection itself.
- `cacheDownSuite`: what every cache driver must do when its server cannot be reached; it needs no
  server. The factory builds a connection (not opened) to a port nobody listens on, under the name
  it is given; the caller resets the pool after each test:

  ```ts
  import { afterEach } from 'vitest';
  import { cache } from '@leyyo/cache';
  import { cacheDownSuite } from '@leyyo/cache-testing';

  afterEach(() => {
    cache.$testReset();
  });

  cacheDownSuite(2, (name) =>
    CacheRedis.create(name).configure({ url: 'redis://127.0.0.1:1', prefix: 't' }).attach(),
  );
  ```

  `connect`, `ping` and a command fail with `CacheUnavailableError`, a second `connect` tries
  again, and `close` after a failed `connect` ends cleanly.

Types:

- `CacheSuiteFactory`: opens a fresh connection; `prefix` (`suite-<pid>-<time>-<count>`) holds the process id, the time the suite was set up and the count of suites set up in this process, so the suites of other processes, and two set up in the same millisecond, keep their own keys on a shared server.
