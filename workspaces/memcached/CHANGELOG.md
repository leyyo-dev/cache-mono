# Changelog

## 2.0.28 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.27 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.26 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 2.0.25 (2026-12-23)

cache: connect and close answer with the cache errors on every driver, pinned by cacheDownSuite (cache-207)

## 2.0.24 (2026-12-16)

Errors about a connection carry connection, driver and op (dsr.10.4)

## 2.0.23 (2026-12-14)

Add deleteIfEqual to the cache and its drivers (cache-195)

## 2.0.22 (2026-12-11)

cache: unique suite prefixes, setIfAbsent, adapter named on a slow close

## 2.0.21 (2026-12-10)

Cache: bound shutdown, cancel driver probes, reopen after a given-up close

## 2.0.20 (2026-12-07)

Raise the base floors of the drivers to the names they import

## 2.0.19 (2026-12-07)

Bound the first cache open and pass its abort signal to the Redis drivers

- core floor ^2.0.168
