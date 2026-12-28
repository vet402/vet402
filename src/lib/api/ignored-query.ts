// ============================================================
// 使わなかった引数を答えに書く。黙って捨てると、呼び手は「絞った答え」「上限の効いた答え」と読む。
// 入口: ignoredQuery、isSpendLimitName、echoName。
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

/** お金の上限のつもりの名前か。迷う名前は上限と読む（払わせない側）。 */
export function isSpendLimitName(name: string): boolean {
  const n = plain(name);
  if (/^(max|limit|cap)$/.test(n) || /budget|ceiling|spend/.test(n)) return true;
  return /max|limit|cap|under|upto|atmost/.test(n) && /usd|price|amount|cost|pay|total|value|pertx|dollar|fee/.test(n);
}

/**
 * allowed に無い引数の一覧（重複なし）。did_you_mean は、区切りと大文字の違い、aliases（区切りを除いた小文字の名前）の順に探す。
 * 名前の長さは 64 字で切る。
 */
export function ignoredQuery(
  params: URLSearchParams,
  allowed: readonly string[],
  suggest: (plainName: string, name: string) => string | null = () => null,
): IgnoredQuery[] {
  const out: IgnoredQuery[] = [];
  for (const name of new Set(params.keys())) {
    if (allowed.includes(name)) continue;
    if (out.length >= IGNORED_QUERY_SHOWN) break;
    const p = plain(name);
    out.push({ name: name.slice(0, 64), did_you_mean: allowed.find((a) => plain(a) === p) ?? suggest(p, name) });
  }
  return out;
}
