# Contributing

Leyyo monorepo of caches (the leyyo `mon` rules). The base package `@leyyo/cache` lives in
`workspaces/base`; every driver is `@leyyo/cache-{role}` in `workspaces/{role}`. The root
`workspaces` field lists them in build order. The developer tools (version, commit, publish,
banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.
`workspaces.md` lists the drivers planned; `docs/design.md` keeps the decisions and their reasons. `@leyyo/cache-aside` (`workspaces/aside`) is not a driver: cache-aside over any connection
(the leyyo `cas` rule), for applications and for leyyo/entity-mono.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/cache` is a peer dependency of every driver, linked with `"*"` as a dev dependency.
- The library of a driver is installed by that driver only and re-exported only from its `/sdk`
  entry (`@leyyo/cache-redis/sdk`), never from its main entry: a driver loads its library with
  `await import(...)` when its connection opens (types with `import type`), so importing it loads
  nothing (the leyyo `dsr.3.8` rule).
- There is no `cache-contracts` and no `cache-types`.
- Inside this repository packages resolve to their source through the `@leyyo/cache-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Cache connections are not providers (`prv.6.1`); the drivers follow the leyyo `dsr` rule. A
  driver `Cache{Driver}` extends `CacheBase<N, O, C>`, its setup `Cache{Driver}Setup` extends
  `CacheSetup`; it has an options type with `prefix`, an on-demand config class
  `Cache{Driver}Config` (`CACHE_{DRIVER}_*`) and its FQN. `.configure(...)` takes the options or the
  config, `.native(...)` the library's own options; `.attach()` adds the connection to the pool
  (`cache.get(name)`, `main` without a name), and `CacheHost` opens and closes them with the
  lifecycle. A cache is `outbound` (`static direction` of `CacheBase`): its config is read at
  start, but it opens on its first command unless it is eager (`eager` of its options,
  `CACHE_{DRIVER}_EAGER`, the area's `CACHE_EAGER`, which wins); the memory cache is eager by
  default (`static defaultEager`). The memory cache, `CacheMemory`, has no config.
- A driver whose servers may stand in more than one way extends `CacheTopologySetup` (`.cluster()`,
  `.proxy()`) instead of `CacheSetup`. Options of `.native(...)` that Leyyo sets itself are
  reported with `warnOwned(native, keys)` of `CacheBase`, never with a log line of the driver.
- Keys break `nam.11.1` on purpose: `<prefix>:<name>:@:{<id>}` for a value (and its entry of "not
  found"), `<name>:#<link>:<key>` for a link, `<name>:$:{<id>}` for a reference,
  `<name>:!<link>:<key>` for the entry of "not found" of a link and `<name>:!` for the mark of the
  last `forget` of a cache-aside with links. The marks (`@`, `#`, `$`, `!`) keep them apart (a link
  name or a key never holds one: the key is encoded), the id is encoded, and the braces are a hash
  tag, so a value and its reference share a slot on a Redis Cluster.
- Hooks (`docs/hooks.md` of leyyo/common-mono): `cache.hook(...)` adds to the `HookSet<CacheHook>`
  of `src/hooks.ts`. The base's `connect()` calls the driver's `open()` and sends `opened` through
  `sourceHookTool` the first time it is open; `close()` calls the driver's `shut()` and sends
  `closed`. Drivers implement `open` and `shut`, never `connect` or `close`. `cache.$testReset()`
  forgets the hooks too.
- A connection's own hooks (`.hook(...)` of `CacheSetup`, the one setup method that may repeat) go
  into a `HookSet` of that setup; it hands the set to the connection with `$leyyo.setHooks(...)` right
  after the factory, so drivers need no code for it, and the base passes it as `own` to
  `sourceHookTool`. The base never checks the area's `isEmpty` itself: the hooks of every data
  source (`sourceHooks` of core) or the connection's own may be there without the area's;
  `sourceHookTool` builds nothing when no hook would take the event. Tests that use `sourceHooks`
  reset it with `sourceHooks.$testReset()`.
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[cache-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- The shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `codeOf`,
  `rejectionOf`, `settle`, a recording transport, `envOf`) and `@leyyo/test/vitest` (`guardSuite`
  for every `guard.test.ts`, `dataSourceContractSuite` for the contract of the area in
  `workspaces/base/test/contract.test.ts`); they are dev dependencies of the root. The contract runs
  through a memory cache that can fail to open (`test/flaky.ts`), with `infra: true`: the host
  registers its checks with `healthChecks` and `cacheMetrics` creates its metrics through
  `metricFactory` of `@leyyo/core`, and the suite reads them from `testTool.infra()`. The packages
  never depend on `@leyyo/app-infra`.
- Every driver runs the shared suite of `@leyyo/cache-testing` (`cacheSuite`) against a real
  server when its server is set (`CACHE_REDIS_URL`, `CACHE_IOREDIS_URL`: `ly-redis`; `CACHE_MEMCACHED_SERVER`: `ly-memcached`; `CACHE_UPSTASH_URL`, `CACHE_UPSTASH_TOKEN`: `ly-upstash`, the REST emulator over `ly-redis`), and is skipped otherwise. The values are in the "Env" blocks of the leyyo catalog (`docker-compose/test-containers/README.md` of leyyo/docker-compose); start a container with `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile <name> up -d`.
- Every driver also runs `cacheDownSuite` of `@leyyo/cache-testing` in its `test/down.test.ts`,
  with no server: against a port nobody listens on (`127.0.0.1:1`), `connect`, `ping` and a command
  fail with `CacheUnavailableError`. The base maps what a driver's `open` and `shut` throw
  (`_errorOf`, as for a command), so a driver never maps them itself.
- The Redis drivers run `cacheSuite` again through a proxy (`CACHE_REDIS_PROXY_URL`,
  `CACHE_IOREDIS_PROXY_URL`: `ly-twemproxy`) and a Redis Cluster (`CACHE_REDIS_CLUSTER_URL`,
  `CACHE_IOREDIS_CLUSTER_URL`: `ly-redis-cluster`), each with its topology (`.proxy()`,
  `.cluster()`).
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
