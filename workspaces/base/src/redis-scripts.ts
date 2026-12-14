import type { CacheErrorClass } from './base.ts';
import { CacheQuotaError } from './errors/cache-quota.error.ts';
import { CacheServerError } from './errors/cache-server.error.ts';

/**
 * What the Redis drivers share: the scripts of the cache and the form of a value that carries its
 * revision. Not for applications.
 * @internal
 */
export interface CacheRedisKit {
  /** A value with its revision, kept in one key: `\x01<revision>\x01<value>`. */
  withRevision(value: string, revision: number): string;
  /**
   * The value of a raw read: as it is, without its revision, or `undefined` for a retired key
   * (`\x01<revision>\x02`).
   */
  read(raw: string | null | undefined): string | undefined;
  /**
   * Writes ARGV[1] with revision ARGV[2] and TTL ARGV[3] into KEYS[1] unless it holds a higher
   * revision; 1 or 0. The revision is compared as a Lua number (a double) but kept as its text.
   * @see IEEE 754
   */
  readonly setIfNewer: string;
  /** Retires KEYS[1]: keeps only the higher of its revision and ARGV[1], with TTL ARGV[2]. */
  readonly retire: string;
  /**
   * Removes KEYS[1] when its value, without its revision, equals ARGV[1]; 1 or 0. A retired key
   * holds no value and stays.
   */
  readonly deleteIfEqual: string;
  /** Removes the sets of KEYS[1..ARGV[1]] with the keys they hold, and the other keys. */
  readonly purge: string;
  /**
   * Writes links KEYS[3..] to the target KEYS[1], adds them to its reference KEYS[2]; TTL ARGV[1];
   * the value ARGV[2] when ARGV[3] is '1', with the revision ARGV[4] when it is not empty: then
   * nothing is written when KEYS[1] holds a higher revision (a retired key too). 1 or 0.
   */
  readonly setLinked: string;
  /** Answers the value of the key KEYS[1] holds, removing a link whose target is gone or retired. */
  readonly follow: string;
  /**
   * The error class of an error reply of a Redis server, by its message: a limit of the server
   * (`OOM`, `BUSY`, `LOADING`, `TRYAGAIN`, too many clients) is `CacheQuotaError`, any other reply
   * `CacheServerError`. The server answered, so neither marks the connection down.
   */
  replyClassOf(message: string): CacheErrorClass;
}

/** Error replies of a Redis server that a limit of the server causes: retrying later may help. */
const LIMIT_REPLIES = /^(OOM|BUSY|LOADING|TRYAGAIN)\b|max number of clients reached/;

const MARK = '\x01';

class CacheRedisKitImpl implements CacheRedisKit {
  // The revision is compared as a number but written as the text it came in: Lua numbers are
  // doubles and would print a large revision (a time in ms) in exponent form.
  readonly setIfNewer = `
local current = redis.call('GET', KEYS[1])
if current then
  local revision = string.match(current, '^\\1(%d+)')
  if revision and tonumber(revision) > tonumber(ARGV[2]) then return 0 end
end
redis.call('SET', KEYS[1], '\\1' .. ARGV[2] .. '\\1' .. ARGV[1], 'EX', ARGV[3])
return 1`;

  readonly retire = `
local current = redis.call('GET', KEYS[1])
local revision = ARGV[1]
if current then
  local held = string.match(current, '^\\1(%d+)')
  if held and tonumber(held) > tonumber(revision) then revision = held end
end
redis.call('SET', KEYS[1], '\\1' .. revision .. '\\2', 'EX', ARGV[2])
return 1`;

  // A value never starts with \x01, so a retired key (`\1<revision>\2`) never equals one.
  readonly deleteIfEqual = `
local current = redis.call('GET', KEYS[1])
if not current then return 0 end
local value = string.match(current, '^\\1%d+\\1(.*)$') or current
if value ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1`;

  readonly purge = `
local refs = tonumber(ARGV[1])
for i = 1, refs do
  local members = redis.call('SMEMBERS', KEYS[i])
  for _, member in ipairs(members) do
    redis.call('DEL', member)
  end
  redis.call('DEL', KEYS[i])
end
for i = refs + 1, #KEYS do
  redis.call('DEL', KEYS[i])
end
return 1`;

  readonly setLinked = `
local ttl = ARGV[1]
if ARGV[3] == '1' then
  if ARGV[4] ~= nil and ARGV[4] ~= '' then
    local current = redis.call('GET', KEYS[1])
    if current then
      local held = string.match(current, '^\\1(%d+)')
      if held and tonumber(held) > tonumber(ARGV[4]) then return 0 end
    end
    redis.call('SET', KEYS[1], '\\1' .. ARGV[4] .. '\\1' .. ARGV[2], 'EX', ttl)
  else
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ttl)
  end
end
for i = 3, #KEYS do
  redis.call('SET', KEYS[i], KEYS[1], 'EX', ttl)
  redis.call('SADD', KEYS[2], KEYS[i])
end
if #KEYS > 2 then
  redis.call('EXPIRE', KEYS[2], ttl)
end
return 1`;

  readonly follow = `
local target = redis.call('GET', KEYS[1])
if not target then
  return false
end
local value = redis.call('GET', target)
if (not value) or string.match(value, '^\\1%d+\\2$') then
  redis.call('DEL', KEYS[1])
  local head, id = string.match(target, '^(.*):@:([^:]*)$')
  if head then
    redis.call('SREM', head .. ':$:' .. id, KEYS[1])
  end
  return false
end
return value`;

  replyClassOf(message: string): CacheErrorClass {
    return LIMIT_REPLIES.test(message) ? CacheQuotaError : CacheServerError;
  }

  withRevision(value: string, revision: number): string {
    return `${MARK}${String(revision)}${MARK}${value}`;
  }

  read(raw: string | null | undefined): string | undefined {
    if (raw === null || raw === undefined) {
      return undefined;
    }
    if (!raw.startsWith(MARK)) {
      return raw;
    }
    const end = raw.indexOf(MARK, 1);
    // A retired key has no second mark: `\x01<revision>\x02`.
    return end < 0 ? undefined : raw.slice(end + 1);
  }
}

/**
 * What the Redis drivers share.
 * @internal
 */
export const cacheRedisKit: CacheRedisKit = new CacheRedisKitImpl();
