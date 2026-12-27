// No imports here: the browser uses this file too, and canonical.ts needs node:crypto.

/**
 * 署名・時刻など、宣言できず測定対象から外す可変クエリ名（小文字比較）。
 * 外した名前は undeclaredQuery として開示する（§5「undeclared とする」）。
 */
export const VOLATILE_QUERY_KEYS: ReadonlySet<string> = new Set([
  "sig",
  "signature",
  "ts",
  "timestamp",
  "nonce",
  "token",
  "apikey",
  "api_key",
  "key",
  "expires",
  "exp",
]);

/** True when a listed URL carries no user name, password, key or signature, so it can be printed as it is. */
export function isPlainListingUrl(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const u = new URL(raw);
  return !u.username && !u.password && ![...u.searchParams.keys()].some((k) => VOLATILE_QUERY_KEYS.has(k.toLowerCase()));
}
