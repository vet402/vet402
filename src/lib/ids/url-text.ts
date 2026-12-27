// No imports here: the browser uses this file too.

/**
 * A sentence that may hold a URL, without what a URL can hide: a user name, a password, a query and a fragment.
 * The site and the path stay, because they say what was asked for.
 */
export function withoutUrlSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    // A password may hold a slash. A port may not, so host:8080/@name keeps its host.
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s@/?#]*:(?!\d+(?:[/?#]|$))[^\s@]*@/gi, "$1")
    .replace(/[^\s/:@]+:[^\s/@]*@(?=\S)/g, "")
    .replace(/(:\/\/[^\s?#]*)\s*[?#]\S*/g, "$1")
    .replace(/\?[^\s=?]+=\S*/g, "");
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
