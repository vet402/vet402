// 検索の答えに足す案内（2026-12-28）: 推測した引数の正しい名前、候補が無い時の理由と次の一手、行の読み方。
// 入口: guessedQueryHelp、noMatchOf、FIND_HOW_TO_USE。
import { CALL_WITH_NOTE } from "@/lib/find/call-with";
import { closestJobsOf } from "@/lib/find/terms";

/** よくある言い方 → 正しい名前。自動では読み替えない（別の意味で送った値で絞らないため）。 */
const GUESSED: Readonly<Record<string, string>> = {
  max_price: "max_usd", max_price_usd: "max_usd", maxprice: "max_usd", price_max: "max_usd", max_amount: "max_usd", max_amount_usd: "max_usd",
  max_cost: "max_usd", budget: "max_usd", price: "max_usd",
  network: "pay_network", chain: "pay_network", chain_id: "pay_network", chainid: "pay_network", networks: "pay_network",
  asset: "pay_asset", token: "pay_asset", currency: "pay_asset",
  query: "q", search: "q", text: "q", keyword: "q", keywords: "q", job: "q", task: "q", term: "q",
  count: "limit", max_results: "limit", top_k: "limit", size: "limit", per_page: "limit", n: "limit",
};

/** 知らない引数の 400 に足す。送られた名前は、上の表にある物だけを写す。 */
export function guessedQueryHelp(names: Iterable<string>, acceptsLimit: boolean): { did_you_mean?: Record<string, string>; message?: string } {
  const did: Record<string, string> = {};
  for (const name of names) {
    const key = name.toLowerCase();
    const right = Object.prototype.hasOwnProperty.call(GUESSED, key) ? GUESSED[key]! : null;
    if (right && right !== name && (right !== "limit" || acceptsLimit)) did[key] = right;
  }
  if (Object.keys(did).length === 0) return {};
  const sent = Object.values(did);
  const next = sent.includes("max_usd")
    ? "To cap the price on one chain, send max_usd=0.01&pay_network=eip155:8453 with q. max_usd is in USDC."
    : sent.some((v) => v.startsWith("pay_"))
      ? "To pick a chain, send pay_network=eip155:8453&pay_asset=USDC with q."
      : "For example q=weather.";
  return {
    did_you_mean: did,
    message: `Send the name on the right side of did_you_mean. ${next}`,
  };
}

/** 値段・網・資産の引数が足りない、または読めない 400 に足す例文。 */
export const PAY_FILTER_MESSAGE =
  "To cap the price on one chain, send max_usd=0.01&pay_network=eip155:8453. pay_asset is then USDC. To name another asset you hold, send pay_network and pay_asset together. call=plain_get needs max_usd, pay_network and pay_asset.";

export const FIND_HOW_TO_USE =
  CALL_WITH_NOTE +
  " delivered_30d counts every chain, and delivered_by_network splits it. To check a row first, send its url, call_with.method and network to /api/v1/check. The id in record_url is no resource_id.";

export type NoMatch = { reason: "no_use_read" | "no_delivered_seller" | "none_within_filters" | "blocked_by_check"; message: string; closest_jobs: string[] };

/** 候補 0 件の理由と、次にできる事。売り手が無い時は無いと言う。 */
export function noMatchOf(input: { q: string | null; terms: readonly string[]; filtered: boolean; blocked?: number }): NoMatch {
  const closest_jobs = input.q === null ? [] : closestJobsOf(input.q, input.terms);
  const next = closest_jobs.length > 0 ? " closest_jobs lists the uses vet402 reads that share a word with this job." : "";
  if (input.blocked) {
    return {
      reason: "blocked_by_check",
      message: `vet402 found sellers for this job and left out the ones GET /api/v1/check answers BLOCK for. excluded_block counts them.${next}`,
      closest_jobs,
    };
  }
  if (input.terms.length === 0) {
    return {
      reason: "no_use_read",
      message: `vet402 found no use it knows in this job, and no seller with recent deliveries whose URL or description holds these words together.${next} known_jobs lists every use.`,
      closest_jobs,
    };
  }
  if (input.filtered) {
    return { reason: "none_within_filters", message: `No seller for this job passed the filters sent. Raise max_usd or leave a filter out to see the others.${next}`, closest_jobs };
  }
  return {
    reason: "no_delivered_seller",
    message: `vet402 read the use in query_terms and has no seller for it that delivered at least 80% of its paid tests in the last 30 days.${next} If you hold a seller URL, send it to https://vet402.com/api/v1/check.`,
    closest_jobs,
  };
}
