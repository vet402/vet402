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

/** More names that hold a secret. They stay out of requests and out of printed URLs, and do not change a listing's id. */
const SECRET_QUERY_KEYS: ReadonlySet<string> = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "auth",
  "authorization",
  "bearer",
  "password",
  "passwd",
  "pwd",
  "secret",
  "client_secret",
  "api-key",
  "x-api-key",
  "awsaccesskeyid",
  "googleaccessid",
]);
/** Signed storage links (S3, GCS) carry their credentials in these families. */
const SECRET_QUERY_PREFIXES = ["x-amz-", "x-goog-"];

export function isSecretQueryName(name: string): boolean {
  const key = name.toLowerCase();
  return VOLATILE_QUERY_KEYS.has(key) || SECRET_QUERY_KEYS.has(key) || SECRET_QUERY_PREFIXES.some((p) => key.startsWith(p));
}

/** True when a listed URL carries no user name, password, key or signature, so it can be printed as it is. */
export function isPlainListingUrl(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const u = new URL(raw);
  const names = [...u.searchParams.keys(), ...new URLSearchParams(u.hash.slice(1)).keys()];
  return !u.username && !u.password && !names.some(isSecretQueryName);
}
