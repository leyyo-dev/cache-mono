# Later phases

- [1][hot] **Redis Cluster and proxies** (the user, 2026-11-10: critical; production runs 3 or 6
  Redis servers behind Twemproxy in Kubernetes). Today the Redis drivers would misbehave there:
  Twemproxy has no `MULTI` (used by `setMany`, `delete`, `addToSet`), and it runs a script on the
  server of its first key without checking the others, so `follow` would look for the value on
  the link's server, miss it and delete the link, silently; `setIfNewer` and `retire` keep the
  value and its revision in two keys (`<key>#rev`).
  - Say it in the setup: `CacheRedis.configure({ url }).cluster()` (Redis Cluster, through the
    cluster client of ioredis and node-redis) and `.proxy()` (Twemproxy and the like: the plain
    client, never `MULTI`); nothing for one server or Sentinel. The connection shows it
    (`topology`).
  - Keep the revision inside the value's own key, so `setIfNewer` and `retire` are one-key scripts
    everywhere (a proxy routes those right).
  - In `cluster` and `proxy`, `follow`, `setLinked` and `purge` take the steps of the base (as on
    Memcached) instead of the multi-key scripts; `@leyyo/cache-aside` puts a value and its
    reference in one slot with a hash tag (`t:{product:42}:@`, `t:{product:42}:$`), so `forget`
    stays one command. Links cannot share the slot (written without the id).
  - Twemproxy honours hash tags only with `hash_tag: "{}"` in its config; without it the value
    and the reference are removed in two steps too.
  - Test locally: a small Redis Cluster and a Twemproxy in front of two Redis servers, added to
    the Docker catalog.
  - leyyo/entity-mono's `Repo` follows (its todo [16]).
- [2][nth] **More drivers**: the rest of `workspaces.md` (Valkey, Memcached, an in-process cache,
  L1/L2).
