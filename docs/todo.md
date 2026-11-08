# Later phases

- [1][mid] **Redis Cluster**: `setIfNewer` and `retire` keep the value and its revision in two keys
  (`<key>#rev`); in a cluster they need the same slot (hash tags) or one key.
- [2][nth] **More drivers**: the rest of `workspaces.md` (Valkey, Memcached, an in-process cache,
  L1/L2).
