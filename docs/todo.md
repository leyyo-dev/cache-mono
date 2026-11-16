# Later phases

- [2][nth] **More drivers**: the rest of `workspaces.md` (Valkey, an in-process cache, L1/L2).
- [3][nth] Take **cache-aside revisions from Redis** instead of the pods' clocks, so clock skew
  between pods can't keep an old value: a counter per key bumped inside the compare-and-set
  script, the source record's own version, or at least Redis `TIME` inside the script.
