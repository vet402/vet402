// ============================================================
// 使わなかった引数を答えに書く。黙って捨てると、呼び手は「絞った答え」「上限の効いた答え」と読む。
// 入口: ignoredQuery、isSpendLimit、echoName。
// 400 にはしない（余分な引数を送る今の客を止めない）。
// ============================================================

export type IgnoredQuery = { name: string; did_you_mean: string | null };

/** 答えに並べる数の上限。引数は呼び手がいくつでも付けられる。 */
export const IGNORED_QUERY_SHOWN = 10;

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 文に写してよい名前。それ以外の字を含む名前は写さない。 */
export function echoName(name: string): string | null {
  return /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : null;
}

const LIMIT_WORD = /max|limit|cap|ceiling|under|upto|atmost/;

/**
 * お金の上限のつもりの引数か。
 * 件数にも普通に使う名前（limit・max・n・count）は上限と読まない。正しい支払いを止めてしまうため。
 *   - budget・spend・cap は、それだけで上限と読む。cap と spend は語として見る（captcha・suspended を拾わない）。
 *   - usd・price・amount・cost は、上限の語（max・limit など）と一緒の時だけ。price や amount だけなら値段のこと。
 *   - max だけの名前は、値に $ か小数がある時だけ。
 */
export function isSpendLimit(name: string, values: readonly string[]): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  const n = plain(name);
  if (n.includes("budget") || /(?<!su)spend/.test(n) || words.includes("cap")) return true;
  if (/usd|price|amount|cost/.test(n)) return LIMIT_WORD.test(n);
  return n === "max" && values.some((v) => /\$|^\s*\d*\.\d+\s*$/.test(v));
}

/**
 * allowed に無い引数の一覧（重複なし）。did_you_mean は、区切りと大文字の違い、aliases（区切りを除いた小文字の名前）の順に探す。
 * 名前の長さは 64 字で切る。
 */
export function ignoredQuery(
  params: URLSearchParams,
  allowed: readonly string[],
  suggest: (plainName: string, name: string, values: string[]) => string | null = () => null,
): IgnoredQuery[] {
  const out: IgnoredQuery[] = [];
  for (const name of new Set(params.keys())) {
    if (allowed.includes(name)) continue;
    if (out.length >= IGNORED_QUERY_SHOWN) break;
    const p = plain(name);
    out.push({ name: name.slice(0, 64), did_you_mean: allowed.find((a) => plain(a) === p) ?? suggest(p, name, params.getAll(name)) });
  }
  return out;
}
