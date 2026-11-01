# Later phases

- **Redis Cluster**: `setIfNewer` and `retire` keep the value and its revision in two keys
  (`<key>#rev`); in a cluster they need the same slot (hash tags) or one key.
- **More drivers**: the rest of `workspaces.md` (Valkey, Memcached, an in-process cache, L1/L2).
