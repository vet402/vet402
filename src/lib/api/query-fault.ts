// ============================================================
// 400 invalid_query の答えに、どれが余分か（not_read）・文・直した呼び出しの URL（call）を書く。
// 入口: queryFault、correctCall、looksLikeHttpsUrl。
// 決まり:
//   - 断る条件はここでは決めない（rejectUnknownQuery が決める）。ここは断ると決まった後の説明だけ。
//   - 余分な引数の名前の隠し方・上限の名前の判定・並べ方は ignored-query.ts と同じ物を使う。
//   - call は、読める引数だけで組み、その口の検査（accepts）を通る時だけ出す。鍵に見える値が入る時は出さない。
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
};

export type QueryFault = { message: string; not_read?: IgnoredQuery[]; call?: string };

/** 別の名前（区切りを除いた小文字）→ その口が読む名前。先に書いた物から、読む物を選ぶ。 */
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
};

export const looksLikeHttpsUrl = (raw: string): boolean => isHttpsAbsoluteUrl(completeHttpsUrl(raw.trim()));

/** did_you_mean。上限の名前は、その口が上限の引数を読む時（max_amount_usd など）だけ、その引数。 */
function suggestFor(allowed: readonly string[]) {
  return (plain: string, name: string, values: readonly string[]): string | null => {
    const target = Object.hasOwn(ALIASES, plain) ? (ALIASES[plain]!.find((a) => allowed.includes(a)) ?? null) : null;
    // 値が URL でない endpoint（出品の id など）を url とは言わない。
    if (target === "url" && !values.some(looksLikeHttpsUrl)) return null;
    if (target !== null) return target;
    return isSpendLimit(name, values) ? (allowed.find((a) => isSpendLimit(a, ["1"])) ?? null) : null;
  };
}

/** 同じ値の重複は 1 つにする。違う値が 2 つある時は、どちらか決められないので null。 */
const oneValue = (values: readonly string[]): string | null => (new Set(values).size === 1 ? values[0]! : null);

/** 読める引数だけで組み直した呼び出しの URL。組めない・検査を通らない・鍵に見える値が入る時は null。 */
export function correctCall(params: URLSearchParams, allowed: readonly string[], route: QueryRoute): string | null {
  if (route.path === null) return null;
  const query = new URLSearchParams();
  for (const name of allowed) {
    if (!params.has(name)) continue;
    const value = oneValue(params.getAll(name));
    if (value === null) return null;
    query.set(name, value);
  }
  // 売り手を別の名前で渡された時（resource=https://… など）は、読む名前に移す。候補が 1 つの時だけ。
  const suggest = suggestFor(allowed);
  for (const target of ["url", "host"]) {
    if (!allowed.includes(target) || query.has(target)) continue;
    const moved = [...new Set(params.keys())].filter((k) => !allowed.includes(k) && suggest(plainName(k), k, params.getAll(k)) === target);
    const value = moved.length === 1 ? oneValue(params.getAll(moved[0]!)) : null;
    if (value !== null) query.set(target, value);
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
  const twice = allowed.find((name) => params.getAll(name).length > 1);
  if (twice !== undefined) said.push(`${twice} was sent ${params.getAll(twice).length} times. Send it once.`);
  said.push(allowed.length > 0 ? "The names in allowed are the query parameters it reads." : "It takes no query parameters.");
  const call = correctCall(params, allowed, route);
  return {
    message: said.join(" "),
    ...(unread.length > 0 ? { not_read: ignoredQuery(params, allowed, suggestFor(allowed)) } : {}),
    ...(call !== null ? { call } : {}),
  };
}
