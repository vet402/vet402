// ============================================================
// 案2（2026-12-28）: https://vet402.com/https://api.exa.ai/search の道から、調べる URL を取り出す純関数。
//
// 届く形は3つ。`//` は Vercel も Next も 308 で `/` 1つに畳むので、アプリが実際に見るのは下の2つ:
//   /https:/host/path          … そのまま書いた形
//   /https%3A%2F%2Fhost%2Fpath … 符号化した形
// 問い合わせの文字列・user:pass・# はここで捨て、返す url には入れない（捨てたことだけ dropped で伝える）。
// 「名前:/」で始まる道だけを受ける。サイトの頁の道にコロンの後の `/` は無い（tests/url-prefix-1228.test.ts が src/app の
// 全部の道で確かめる）。https:// の無い /api.exa.ai/search は受けない: 点つきの名前は index.php・x.md のような
// 無いファイルと見分けられず、404 が「記録なし」の 200 に変わる。
// ============================================================

/** src/lib/mcp/schemas.ts の MAX_URL_CHARS と同じ（試験が突き合わせる）。proxy は全部の要求で読まれるので、zod を引き込まない。 */
export const URL_PREFIX_MAX_CHARS = 2048;

export type UrlPrefixRefusal = "http" | "own_url" | "invalid";
export type UrlPrefixTarget =
  | { kind: "ok"; url: string; dropped: boolean }
  | { kind: "refused"; reason: UrlPrefixRefusal };

const PREFIX_RE = /^\/([a-z][a-z0-9+.-]*)(:|%3a)(\/|%2f|$)/i;
/** 制御文字・空白・逆斜線。new URL はタブと改行を黙って消し、`\` を `/` と読むので、その前に断る。 */
const UNSAFE_RE = /[\u0000-\u0020\u007f\\]/;

/**
 * 打たれたままのホスト名。completeHttpsUrl（src/lib/ids/url-text.ts）と同じく、名前は ASCII の [a-z0-9.-] だけを読む
 * （あちらは https:// の無い文字を補うかの判断なので、ポートと IP アドレスも断る。ここは https:// つきなので通す）。
 * 全角・似た文字・xn-- は、見た目と違う売り手の記録を返すので断る（new URL は全角を ASCII に直してしまう）。
 */
function isPlainTypedHost(rest: string): boolean {
  const authority = rest.split(/[/?#]/, 1)[0]!;
  const host = authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return /^[a-z0-9.-]+$/i.test(host) && !/(?:^|\.)xn--/i.test(host);
}

function isOwnHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, "");
  return h === "vet402.com" || h.endsWith(".vet402.com");
}

/** null は「この形ではない」（いつもの頁として進む）。 */
export function parseUrlPrefix(pathname: string, search = ""): UrlPrefixTarget | null {
  const m = PREFIX_RE.exec(pathname);
  if (!m) return null;
  let text = pathname.slice(1);
  if (m[2] !== ":" || m[3].length > 1) {
    try {
      text = decodeURIComponent(text);
    } catch {
      return { kind: "refused", reason: "invalid" };
    }
  }
  const scheme = m[1].toLowerCase();
  if (scheme === "http") return { kind: "refused", reason: "http" };
  if (scheme !== "https" || UNSAFE_RE.test(text)) return { kind: "refused", reason: "invalid" };
  const rest = text.slice(scheme.length + 1).replace(/^\/+/, "");
  if (!isPlainTypedHost(rest)) return { kind: "refused", reason: "invalid" };
  let u: URL;
  try {
    u = new URL(`https://${rest}`);
  } catch {
    return { kind: "refused", reason: "invalid" };
  }
  const dropped = search.length > 1 || u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "";
  u.username = "";
  u.password = "";
  u.search = "";
  u.hash = "";
  if (u.hostname === "" || u.href.length > URL_PREFIX_MAX_CHARS) return { kind: "refused", reason: "invalid" };
  // 入れ子（/https://vet402.com/https://…）を回さない。
  if (isOwnHost(u.hostname)) return { kind: "refused", reason: "own_url" };
  return { kind: "ok", url: u.href, dropped };
}
