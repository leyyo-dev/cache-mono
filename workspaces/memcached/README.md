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

                                                                     ░██                        ░██
                                                                     ░██                        ░██
░█████████████  ░███████ ░█████████████  ░███████  ░██████  ░███████ ░████████  ░███████  ░████████
░██   ░██   ░██░██    ░██░██   ░██   ░██░██    ░██      ░██░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░█████████░██   ░██   ░██░██        ░███████░██       ░██    ░██░█████████░██    ░██
░██   ░██   ░██░██       ░██   ░██   ░██░██    ░██░██   ░██░██    ░██░██    ░██░██       ░██   ░███
░██   ░██   ░██ ░███████ ░██   ░██   ░██ ░███████  ░█████░██░███████ ░██    ░██ ░███████  ░█████░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cache
🟩 memcached

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cache-memcached

The Memcached driver of the Leyyo cache, through memcache-client. It is the only package that
installs `memcache-client`; applications import `MemcacheClient` from here when they need it.

```bash
npm install @leyyo/core @leyyo/cache @leyyo/cache-memcached
```

```ts
MemcachedCache.create('main').attach(); // MEMCACHED_SERVER
MemcachedCache.create('pages')
  .memcached({ server: 'cache-1:11211' })
  .cache({ prefix: 'web' })
  .attach();
```

- `MEMCACHED_SERVER` (`MemcachedConfig`, `host:port`) is read when the connection opens, unless
  `.memcached({ server })` gives one. The other options go to memcache-client as they are; Leyyo
  sets `ignoreNotStored` and the lifetime of every write.
- Memcached has no sets and no scripts. A key holds one encoded text (a value, a value with its
  revision, a retired revision or a set), and revision-guarded writes and sets read, check and
  write with CAS, retrying when another writer came first. After 16 lost rounds `setIfNewer`
  answers `false` (the value stays out of the cache) and `retire` and `addToSet` fail with
  `CacheUnavailableError`.
- A plain `set` replaces the revision a key remembers; use `setIfNewer` for keys guarded by a
  revision.
- Keys, with their prefix, are at most 250 bytes without whitespace or control characters; others
  are a `DeveloperError` (`leyyo.cache.memcached.invalid-key`). A TTL above 30 days is sent as a
  Unix time, as Memcached expects. Values are at most the server's item size (1 MB by default).
- Text another client wrote under the same keys reads as missing.
- memcache-client has no SASL; reach the server over a private network, with `tls` when needed.
- `tslib` is a dependency because `memcache-parser`, which memcache-client uses, requires it
  without declaring it.
