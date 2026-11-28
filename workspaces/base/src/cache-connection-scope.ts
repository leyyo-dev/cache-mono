// leyyo-define:literal
const ITEMS = ['process', 'request'] as const;
/**
 * How long the client of a cache connection lives (`connectionScope` of the options): `process`,
 * opened once (at bootstrap when eager, else on the first command) and shared by every command
 * until shutdown (Node.js); `request`, one per request, for a runtime that forbids reusing a socket
 * across requests (Cloudflare Workers).
 */
export type CacheConnectionScope = (typeof ITEMS)[number];
/** Every `CacheConnectionScope`. */
export const CacheConnectionScopeItems: readonly [CacheConnectionScope, ...CacheConnectionScope[]] =
  ITEMS;
