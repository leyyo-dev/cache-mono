# Later phases

- [2][nth] **More drivers**: the rest of `workspaces.md` (Valkey, an in-process cache, L1/L2).
- [3][nth] Take **cache-aside revisions from Redis** instead of the pods' clocks, so clock skew
  between pods can't keep an old value: a counter per key bumped inside the compare-and-set
  script, the source record's own version, or at least Redis `TIME` inside the script.

## From the notes (user, 2026-11-17)

- [4][mid] Cache **"not found" in `readBy`** of `@leyyo/cache-aside` (`aside/src/cache-aside.ts`,
  near line 298): a missing link key reaches the loader on every read today (g:cas.1.1, the
  negative cache of 5 minutes, cleared by an insert).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [5][mid] The README leaves out the `aside` workspace (`@leyyo/cache-aside`).

## From the SDK list (user, 2026-11-18)

- [6][low] Add **Upstash Redis** over HTTP (`@upstash/redis`) as a cache driver, and as a store of
  `@leyyo/caller-limit` (leyyo/caller-mono).
