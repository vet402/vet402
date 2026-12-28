// ============================================================
// 400 invalid_query の答えに、どれが余分か（not_read）・文・直した呼び出しの URL（call）を書く。
// 入口: queryFault、correctCall、changesNothing、looksLikeHttpsUrl。
// 決まり:
//   - 断る条件はここでは決めない（rejectUnknownQuery が決める）。ここは断ると決まった後の説明だけ。
//   - 余分な引数の名前の隠し方・上限の名前の判定・並べ方は ignored-query.ts と同じ物を使う。
//   - call は、元の要求と同じ意味だと言える時だけ出す。読まなかった引数は、意味を変えないと分かっている物（HARMLESS）か、
//     同じ意味の読む名前へ移せた物（ALIASES・区切りと大文字の違い）でなければならない。それ以外（知らない名前も）は、
//     上限・網・method・売り手・取引・支払う人かもしれないので、落とした URL を渡さず文だけで答える。
//   - call は、その口の検査（accepts）を通り、鍵や個人に見える値が無い時だけ出す。
// ============================================================
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { SITE_URL } from "@/lib/site-url";
import { UUID_RE } from "@/lib/validation/uuid";
import { carriesSecret, echoName, ignoredQuery, isSpendLimit, plainName, type IgnoredQuery } from "./ignored-query";

export type QueryRoute = {
  /** 口の道（/api/v1/check など）。null の時は call を出さない（本文が要る口、道に呼び手の文字が入る口）。 */
  path: string | null;
  /** 組み直した引数で、その口の検査を通るか。引数の無い口は省く。 */
  accepts?: (query: URLSearchParams) => boolean;
  /** 上限の名前を送られた時に足す文。 */
  limitNote?: string;
  /** 近い名前。did_you_mean にだけ使い、call には移さない（同じ意味とは限らない）。返すのは、その口が読む名前だけ。 */
  guess?: (name: string) => string | null;
  /** 正しい書き方の文。call を出せない時に足す。 */
  form?: string;
};

export type QueryFault = { message: string; not_read?: IgnoredQuery[]; call?: string };

/** 売り手の URL の & を % で書かずに送ると、& の後ろがこの口の引数に見える。 */
const URL_ENCODE_NOTE = "If those parameters belong to the seller URL, percent-encode the whole URL (& as %26) and send it as one url value.";

/** 落としても、頼んだ事が変わらない名前: 計測用とキャッシュよけ。迷う名前は足さない。 */
const HARMLESS = /^(?:utm_[a-z_]+|gclid|fbclid|msclkid|cb|_|cache_?buster?)$/;
export const changesNothing = (name: string): boolean => HARMLESS.test(name);

/** 別の名前（区切りを除いた小文字）→ その口が読む名前。先に書いた物から、読む物を選ぶ。値がそのまま同じ意味になる物だけを置く。 */
const ALIASES: Record<string, readonly string[]> = {
  resource: ["url"],
  resourceurl: ["url"],
  endpoint: ["url"],
  endpointurl: ["url"],
  sellerurl: ["url"],
  uri: ["url"],
  link: ["url"],
  url: ["host"],
  domain: ["host"],
  hostname: ["host"],
  chain: ["network"],
  chainid: ["network"],
  caip2: ["network"],
  httpmethod: ["method"],
  verb: ["method"],
  address: ["wallet"],
  walletaddress: ["wallet"],
  query: ["q"],
  search: ["q"],
  // 1 回の支払いの上限を USD で言う名前だけ。1 日の予算や単位の違う名前（daily_budget・max_cents）は、意味が違うので移さない。
  maxusd: ["max_amount_usd"],
  maxpaymentusd: ["max_amount_usd"],
  maxperpaymentusd: ["max_amount_usd"],
  maxpertxusd: ["max_amount_usd"],
  maxpriceusd: ["max_amount_usd"],
};

/** 同じ意味の読む名前。無ければ null。記号の付いた名前（network!=base の network! など）は、否定かもしれないので移さない。 */
function renameOf(name: string, values: readonly string[], allowed: readonly string[]): string | null {
  if (!/^[A-Za-z][A-Za-z0-9]*(?:[_.-][A-Za-z0-9]+)*$/.test(name)) return null;
  const plain = plainName(name);
  const target = allowed.find((a) => plainName(a) === plain) ?? (Object.hasOwn(ALIASES, plain) ? (ALIASES[plain]!.find((a) => allowed.includes(a)) ?? null) : null);
  // 値が URL でない endpoint（出品の id など）を url とは言わない。
  return target === "url" && !values.some(looksLikeHttpsUrl) ? null : target;
}

export const looksLikeHttpsUrl = (raw: string): boolean => isHttpsAbsoluteUrl(completeHttpsUrl(raw.trim()));

/** did_you_mean。上限の名前は、その口が上限の引数を読む時（max_amount_usd など）だけ、その引数。 */
function suggestFor(allowed: readonly string[], guess: QueryRoute["guess"]) {
  return (_plain: string, name: string, values: readonly string[]): string | null =>
    renameOf(name, values, allowed) ?? guess?.(name) ?? (isSpendLimit(name, values) ? (allowed.find((a) => isSpendLimit(a, ["1"])) ?? null) : null);
}

const sameValue = (name: string, a: string, b: string): boolean => (name === "url" ? completeHttpsUrl(a) === completeHttpsUrl(b) : a === b);

/** 同じ値の重複は 1 つにする。違う値が 2 つある時は、どちらか決められないので null。 */
const oneValue = (values: readonly string[]): string | null => (new Set(values).size === 1 ? values[0]! : null);

/** 元の要求と同じ意味の、直した呼び出しの URL。同じ意味だと言えない・検査を通らない・写せない値が入る時は null。 */
export function correctCall(params: URLSearchParams, allowed: readonly string[], route: QueryRoute): string | null {
  if (route.path === null) return null;
  const query = new URLSearchParams();
  for (const name of allowed) {
    if (!params.has(name)) continue;
    const value = oneValue(params.getAll(name));
    if (value === null) return null;
    query.set(name, value);
  }
  for (const name of new Set(params.keys())) {
    if (allowed.includes(name) || changesNothing(name)) continue;
    const target = renameOf(name, params.getAll(name), allowed);
    const value = oneValue(params.getAll(name));
    if (target === null || value === null) return null;
    const kept = query.get(target);
    if (kept !== null && !sameValue(target, kept, value)) return null;
    if (kept === null) query.set(target, value);
  }
  const url = query.get("url");
  if (url !== null) query.set("url", completeHttpsUrl(url));
  for (const [name, value] of query) if (!isPublicId(name, value) && carriesSecret(value)) return null;
  if (route.accepts && !route.accepts(query)) return null;
  const search = query.toString();
  return `${SITE_URL}${route.path}${search ? `?${search}` : ""}`;
}

/** 英字と数字が混ざるが、鍵ではない物: 出品の uuid、EVM のアドレス、網の名前（solana:5eykt… など。知らない網は accepts が断る）。 */
const isPublicId = (name: string, value: string): boolean =>
  UUID_RE.test(value) || /^0x[0-9a-fA-F]{40}$/.test(value) || name === "network" || name === "pay_network";

export function queryFault(params: URLSearchParams, allowed: readonly string[], route: QueryRoute): QueryFault {
  const unread = [...new Set(params.keys())].filter((k) => !allowed.includes(k));
  const said: string[] = [];
  if (unread.length > 0) {
    const name = echoName(unread[0]!);
    said.push(name === null ? "This route does not read one of the parameters you sent (see not_read)." : `This route does not read ${name}.`);
    if (route.limitNote && unread.some((k) => isSpendLimit(k, params.getAll(k)))) said.push(route.limitNote);
  }
  if (unread.length > 0 && params.getAll("url").some((v) => v.includes("?"))) said.push(URL_ENCODE_NOTE);
  const twice = allowed.find((name) => params.getAll(name).length > 1);
  if (twice !== undefined) said.push(`${twice} was sent ${params.getAll(twice).length} times. Send it once.`);
  const call = correctCall(params, allowed, route);
  if (call === null && route.path !== null && unread.some((k) => !changesNothing(k) && renameOf(k, params.getAll(k), allowed) === null)) {
    said.push("Leaving out a parameter could change what you asked for, so this answer has no corrected URL.");
  }
  said.push(allowed.length > 0 ? "The names in allowed are the query parameters it reads." : "It takes no query parameters.");
  if (call === null && route.form) said.push(route.form);
  return {
    message: said.join(" "),
    ...(unread.length > 0 ? { not_read: ignoredQuery(params, allowed, suggestFor(allowed, route.guess)) } : {}),
    ...(call !== null ? { call } : {}),
  };
}
