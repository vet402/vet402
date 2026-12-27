// No imports here: the browser uses this file too.

/** A key typed next to its name, and keys that are known by their first letters. */
const NAMED_KEY =
  /\b(?:api[_-]?key|(?:access|auth|refresh)[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|secret|passw(?:or)?d)\s*[=:]\s*\S+/gi;
// "token: USDC" and "token: 0x…" name what to look up, so only a long value goes.
const NAMED_TOKEN = /\btoken\s*[=:]\s*(?!0x)\S{12,}/gi;
const BEARER = /\bBearer\s+(?=\S*[\d_.-])\S{12,}/gi;
const KNOWN_KEY =
  /\b(?:sk|rk|pk)[_-][A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;

/**
 * A sentence that may hold a URL or a key, without what a URL can hide: a user name, a password, a query and a fragment.
 * The site and the path stay, because they say what was asked for.
 */
export function withoutUrlSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    // A password may hold a slash. A port may not, so host:8080/@name keeps its host.
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s@/?#]*:(?!\d+(?:[/?#]|$))[^\s@]*@/gi, "$1")
    .replace(/[^\s/:@]+:[^\s/@]*@(?=\S)/g, "")
    .replace(/(:\/\/[^\s?#]*)\s*[?#]\S*/g, "$1")
    .replace(/\?[^\s=?]+=\S*/g, "")
    .replace(NAMED_KEY, "")
    .replace(NAMED_TOKEN, "")
    .replace(BEARER, "")
    .replace(KNOWN_KEY, "");
}

/**
 * 2026-12-08 監査 N-7: https:// を補うのは「空白が無く、ドット付きのホスト名で始まる」入力だけ。
 * それ以外（"not a url" など）はそのまま返し、new URL が落ちて画面内の例つき案内になる（サーバーへ送らない）。
 */
const BARE_HOST_START = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+(?::\d{1,5})?(?:[/?#]|$)/u;

/** Adds https:// when the text is a bare host. The server reads /?q= with it, so it lives outside the browser files. */
export function withHttpsScheme(raw: string): string {
  const v = raw.trim();
  if (v === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v;
  if (/\s/.test(v) || !BARE_HOST_START.test(v)) return v;
  return `https://${v}`;
}

/**
 * What GET /api/v1/check, check/batch, find and the MCP tools read as a URL. The scheme itself is added by withHttpsScheme.
 * It is added to a plain domain name and nothing else: text with a port, an IP address or localhost comes back unchanged,
 * and the caller's https check then refuses it as before. Text that already names a scheme comes back as it was sent.
 */
export function completeHttpsUrl(raw: string): string {
  const v = raw.trim();
  if (/^[^/?#]*:/.test(v)) return raw;
  const completed = withHttpsScheme(v);
  if (completed === v) return raw;
  try {
    // The parsed host is what a request would reach: 127.1 and full-width digits become an IP address here.
    const last = new URL(completed).hostname.split(".").at(-1) ?? "";
    return last !== "localhost" && /^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(last) ? completed : raw;
  } catch {
    return raw;
  }
}
