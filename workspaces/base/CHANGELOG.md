# Changelog

## 2.0.52 (2026-12-29)

docs: the request scope of a connection is reserved and refused today

## 2.0.51 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.50 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.49 (2026-12-25)

cache: a connection another area builds for itself is not built again by the pool when that build failed

## 2.0.48 (2026-12-25)

cache: a forgotten value never comes back into the local layers and is retired once an unreachable cache answers

## 2.0.46 (2026-12-24)

READMEs: the lists of environment keys, errors, codes and literals written by leyyo-build lists and checked with the others (broker-11)

## 2.0.45 (2026-12-24)

cache-ioredis: Redis Sentinel checked by the transport policy on both legs, an idle connection leaves a frozen primary; cache-redis refuses the URL of a sentinel (cache-224)

## 2.0.44 (2026-12-23)

the host uses the core's attach watch (record-39)

## 2.0.43 (2026-12-23)

cache: a source attached after the host's bootstrap is opened, checked and closed by the host (record-39)

## 2.0.42 (2026-12-23)

cache: connect and close answer with the cache errors on every driver, pinned by cacheDownSuite (cache-207)

## 2.0.41 (2026-12-18)

Move the pool onto core's dataSourcePools (common-1980)

## 2.0.40 (2026-12-17)

Lazy part of the data-source contract suite (test-153)

## 2.0.39 (2026-12-16)

Errors about a connection carry connection, driver and op (dsr.10.4)

## 2.0.38 (2026-12-16)

Host starts its connections with connections.startAll (llm-12)

## 2.0.37 (2026-12-14)

Add deleteIfEqual to the cache and its drivers (cache-195)

## 2.0.36 (2026-12-14)

Name the external standards the code follows with @see tags (common-155)

## 2.0.35 (2026-12-11)

a connection another driver opened counts as opened: isOpen in the connection spec (common-1503)

## 2.0.34 (2026-12-11)

cache: unique suite prefixes, setIfAbsent, adapter named on a slow close

## 2.0.33 (2026-12-10)

Cache: bound shutdown, cancel driver probes, reopen after a given-up close

## 2.0.32 (2026-12-07)

Bound the first cache open and pass its abort signal to the Redis drivers

- core floor ^2.0.168
