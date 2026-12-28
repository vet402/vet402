// ============================================================
// 推測で叩かれた /api の道から、実在の口を 1 つ選ぶ（2026-12-28）。自動の転送はしない。
// 打たれた値（道・問い合わせの文字列）は答えに写さない: 鍵やメールが入りうる。見本は決まった売り手の URL。
// 選び方: (1) /v1 の抜け・末尾の / や .json・単数と複数・綴りの大小の違いを直すと実在の口に当たる → その口
//         (2) 意味の近い語の小さな表 → check / find / after-pay / track-record。無ければ null。
// 入口: didYouMean、safeApiPath。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { routeIsOff } from "@/lib/docs/off-routes";
import { API_ROUTES } from "./api-routes.generated";
import { AFTER_PAY_EXAMPLE_BODY, CHECK_EXAMPLE_URL, EXAMPLE_SELLER_URL, FIND_EXAMPLE_URL } from "./entry";

export type DidYouMean = {
  method: string;
  /** そのまま呼べる URL。{…} が残る時は、その部分に自分の値を入れる。 */
  url: string;
  about: string;
  /** POST の見本の本文。 */
  body?: string;
};

const CHECK: DidYouMean = { method: "GET", url: CHECK_EXAMPLE_URL, about: "What vet402 recorded when it paid an x402 URL. Put the URL you are about to pay in the parameter named url." };
const FIND: DidYouMean = { method: "GET", url: FIND_EXAMPLE_URL, about: "Sellers that delivered to vet402 for a job. Put the job in the parameter named q. Check the one you pick with /api/v1/check before you pay." };
const AFTER_PAY: DidYouMean = { method: "POST", url: `${SITE_URL}/api/v1/after-pay`, about: `Check a payment you already made, from its network and transaction hash. The same as text: open ${SHORT_TX_FORM}`, body: AFTER_PAY_EXAMPLE_BODY };
const TRACK_RECORD: DidYouMean = { method: "GET", url: `${SITE_URL}/api/v1/track-record`, about: "How often content came back when vet402 sent a payment." };
const ROUTE_LIST: DidYouMean = { method: "GET", url: `${SITE_URL}/docs/api.md`, about: "The public routes, one line each." };

const WORDS: readonly (readonly [DidYouMean, readonly string[]])[] = [
  [CHECK, ["check", "checks", "verify", "verification", "trust", "score", "scores", "reputation", "validate", "validation", "decision", "decisions", "verdict", "risk", "rating", "lookup", "seller-check", "check-seller", "is-safe", "safe", "scan", "inspect", "assess", "evaluate"]],
  [FIND, ["find", "search", "discover", "discovery", "services", "service", "sellers", "seller", "list", "catalog", "directory", "alternatives", "recommend", "recommendations", "query", "bazaar", "apis", "tools"]],
  [AFTER_PAY, ["after-pay", "afterpay", "after-payment", "transaction", "transactions", "tx", "payment", "payments", "refund", "refunds", "dispute", "settlement"]],
  [TRACK_RECORD, ["track-record", "trackrecord", "delivery-rate", "statistics"]],
  [ROUTE_LIST, ["docs", "openapi", "swagger", "schema", "routes", "endpoints", "help", "index"]],
];
const BY_WORD = new Map(WORDS.flatMap(([to, words]) => words.map((w) => [w, to] as const)));

/** 書き方の違いだけを消した形。 */
function normal(path: string): string {
  return path
    .toLowerCase()
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "")
    .replace(/^\/api(?:\/v\d+)*(?=\/|$)/, "")
    .replace(/\.json$/, "")
    .replace(/_/g, "-");
}
const singular = (path: string) => path.replace(/s(?=\/|$)/g, "");

/** 必須の引数の見本の値。表に無い名前は {名前} のまま見せる（day={day}）。/resolve の q は URL を取る。 */
const SAMPLE: Record<string, string> = { url: EXAMPLE_SELLER_URL, q: EXAMPLE_SELLER_URL, host: new URL(EXAMPLE_SELLER_URL).host, origin: new URL(EXAMPLE_SELLER_URL).origin };
const query = (needs: readonly string[]) =>
  needs.length === 0 ? "" : `?${needs.map((n) => `${n}=${SAMPLE[n] === undefined ? `{${n}}` : encodeURIComponent(SAMPLE[n])}`).join("&")}`;

/** 値の入る所が無い口だけを、書き方の違いから直接当てる。 */
const FIXED = API_ROUTES.filter((r) => !r.path.includes("{") && !routeIsOff(r.path));
const BY_PATH = new Map<string, (typeof FIXED)[number]>();
for (const key of [normal, (p: string) => singular(normal(p))]) {
  for (const r of FIXED) if (!BY_PATH.has(key(r.path))) BY_PATH.set(key(r.path), r);
}

export function didYouMean(pathname: string, method: string): DidYouMean | null {
  const path = normal(pathname);
  const words = path.split("/").filter(Boolean);
  const route = BY_PATH.get(path) ?? BY_PATH.get(singular(path));
  if (route) {
    // 見本のある口は見本ごと返す。同じ道に GET と POST がある時は呼ばれた方を選ぶ。
    const ready = [CHECK, FIND, AFTER_PAY, TRACK_RECORD].find((d) => d.method === route.method && new URL(d.url).pathname === route.path);
    if (ready) return ready;
    const same = FIXED.find((r) => r.path === route.path && r.method === method) ?? route;
    return { method: same.method, url: `${SITE_URL}${same.path}${query(same.needs)}`, about: `${same.summary}${same.key ? ". Needs an API key." : ""}` };
  }
  // 後ろの語ほど、したい事を表す（/sellers/x/score は score）。
  for (const w of words.reverse()) {
    const hit = BY_WORD.get(w);
    if (hit) return hit;
  }
  return null;
}

/** 道の写しに残してよい区切り: 英単語 2 つまで。文の形・鍵・URL・メール・番号の形は伏せる。 */
const PLAIN_SEGMENT = /^(?:v\d{1,2}|x402|erc-?8004|l0|[a-z]{1,20}(?:[-_.][a-z]{1,20})?)$/i;
export function safeApiPath(pathname: string): string {
  return pathname
    .slice(0, 256)
    .split("/")
    .map((s) => (s === "" || PLAIN_SEGMENT.test(s) ? s : "{value}"))
    .join("/");
}
