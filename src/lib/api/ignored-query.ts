// ============================================================
// 使わなかった引数を答えに書く。黙って捨てると、呼び手は「絞った答え」「上限の効いた答え」と読む。
// 入口: ignoredQuery、isSpendLimit、echoName、plainName。
// 400 にはしない（余分な引数を送る今の客を止めない）。
// ============================================================

import { withoutUrlSecrets } from "@/lib/ids/url-text";

export type IgnoredQuery = { name: string; did_you_mean: string | null };

/** 答えに並べる数の上限。引数は呼び手がいくつでも付けられる。 */
export const IGNORED_QUERY_SHOWN = 10;

/** 区切りと大文字の違いを消した名前。 */
export const plainName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 鍵のように見える名前: 決まった書き出しか、英字と数字の混ざった 12 字以上の続き。 */
const KEY_LIKE = /(?:sk|rk|pk)[_-](?:live|test|proj|ant)|(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{12,}/i;

const EMAIL = /[^\s/@?#]+@[^\s/@?#]+\.[a-z]{2,}/i;

/** 鍵・メールアドレスか、URL に隠れうる物（資格情報・問い合わせの文字列・#）が入っていそうな値。迷う物は true（写さない側）。 */
export function carriesSecret(value: string): boolean {
  let plain = value;
  try {
    plain = decodeURIComponent(value);
  } catch {
    // 壊れた % はそのまま見る。
  }
  return [value, plain].some((v) => KEY_LIKE.test(v) || EMAIL.test(v) || withoutUrlSecrets(v) !== v);
}

/** 答えに写してよい名前。写せない時は null（売り手の書いた文や鍵を、vet402 の答えに載せない）。 */
export function echoName(name: string): string | null {
  return /^[A-Za-z0-9_.-]{1,40}$/.test(name) && !KEY_LIKE.test(name) && withoutUrlSecrets(name) === name ? name : null;
}

/** 上限の語を含むが、呼び手の決めた上限ではない名前: 402 の値段の欄（x402 v1）、ガスと手数料の上限、時価総額、使った額、状態や種類（has_…・within_…・…_reached・…_type）。 */
const NOT_A_LIMIT = /^maxamountrequired$|gas$|(?:fee|tip)cap$|marketcap|staleness$|^(?:has|within|over)|(?:type|reached|exceeded|remaining)$|^spendsofar$|^(?!max).*spent$/;
/** 考える量・時間・再試行の予算。お金ではない。 */
const OTHER_BUDGET = /(?:thinking|reasoning|token|retry|time|latency|error|step)s?budget/;
/** 時間・桁・件数・割合・種類で終わる名前。ただし per の後（max_usd_per_order など）は、お金の上限の単位。 */
const COUNT_WORD = /^(?:age|seconds|ms|order|decimals|results|items|count|size|bytes|tokens|calls|retries|requests|attempts|timeout|length|pages|payees|payments|id|weight|rate|ratio|impact|deviation|percent|pct|bps|name|category|currency|period|policy)$/;
/** 1 回あたり、の名前（max_per_call・tx_limit・perRequestLimit）。値が小数の時だけお金と読む。 */
const PER_PAYMENT = /per(?:call|request|tx|transaction|payment|purchase)|^(?:tx|transaction)limit$/;
const DECIMAL = /^\s*\d*\.\d+\s*$/;
const LIMIT_WORD = /max|(?<!un)limit|(?<![a-z])cap(?![a-z])|ceiling|under(?!l)|up_?to|at_?most|threshold/;
const MONEY_WORD = /usd|dollar|price|amount|cost|pay(?!er|load|to)|(?<!su)spend(?!er)|value|total|fee(?!d)|pertx|charge|debit|bid|cents/;

/**
 * お金の上限のつもりの引数か。
 *   - budget・spend・cap は、それだけで上限と読む（captcha・suspended・Permit2 の spender は拾わない）。
 *   - お金の語（usd・price・pay・fee など）は、上限の語（max・limit など）と一緒の時だけ。price や amount だけなら値段のこと。
 *   - max・limit などの上限の語だけの名前は、件数にも使うので、値に $・usd・小数がある時だけ。
 * ここで拾えない名前は支払いを止めない。その時は pay-lead.ts の spending_limit が、上限が効いていないと知らせる。
 */
export function isSpendLimit(name: string, values: readonly string[]): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const n = plainName(name);
  if (NOT_A_LIMIT.test(n) || OTHER_BUDGET.test(n) || (COUNT_WORD.test(words.at(-1) ?? "") && !words.includes("per"))) return false;
  if (n.includes("budget") || /(?<!su)spend(?!er)/.test(n) || words.includes("cap")) return true;
  const limit = LIMIT_WORD.test(words.join("_"));
  if (limit && (MONEY_WORD.test(n) || values.some((v) => v.includes("$")) || (PER_PAYMENT.test(n) && values.some((v) => DECIMAL.test(v))))) return true;
  return /^(?:max|maximum|limit|ceiling|allowance)$/.test(n) && values.some((v) => /\$|\d\s*usdc?\s*$|^\s*\d*\.\d+\s*$/i.test(v));
}

/**
 * allowed に無い引数の一覧（重複なし）。did_you_mean は、区切りと大文字の違い、aliases（区切りを除いた小文字の名前）の順に探す。
 * 写せない名前（echoName が null）は "(not shown)" と書く。
 * did_you_mean のある物を先に並べる（余分な引数が多くても、読まなかった上限が一覧に残る）。
 */
export function ignoredQuery(
  params: URLSearchParams,
  allowed: readonly string[],
  suggest: (plain: string, name: string, values: string[]) => string | null = () => null,
): IgnoredQuery[] {
  const out: IgnoredQuery[] = [];
  for (const name of new Set(params.keys())) {
    if (allowed.includes(name)) continue;
    const p = plainName(name);
    out.push({ name: echoName(name) ?? "(not shown)", did_you_mean: allowed.find((a) => plainName(a) === p) ?? suggest(p, name, params.getAll(name)) });
  }
  return [...out.filter((q) => q.did_you_mean !== null), ...out.filter((q) => q.did_you_mean === null)].slice(0, IGNORED_QUERY_SHOWN);
}
