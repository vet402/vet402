// ============================================================
// 判定の答えの先頭に置く「この答えでは払わない」。呼び手自身の上限か規則が断った時と、上限が効いていない時だけ出す。
// 入口: payLead、spendingLimitLead、suggestDecisionQuery、DECISION_QUERY。
// 決まり:
//   - 売り手の判定（recommendation）は書き換えない。ここは呼び手の規則の結果で、別の欄。
//   - 払ってよい時は何も足さない。pay: true とは言わない（呼び手の規則が通っただけで、払う前の確かめは他にもある）。
//   - do・answer・next は、答えの先頭の要約（answer_summary.v1）と同じ名前と同じ語。
// ============================================================
import { isSpendLimit, plainName } from "@/lib/api/ignored-query";
import { CALLER_POLICY_QUERY_KEYS, type CallerPolicy, type CallerPolicyReason } from "./caller-policy";

/** /api/v1/resources/{id}/decision が読む引数。 */
export const DECISION_QUERY = [
  "role",
  "payer",
  "caller_dialect",
  "network",
  "allow_without_l1",
  "include_score",
  "url",
  ...CALLER_POLICY_QUERY_KEYS,
] as const;

const ALIASES: Record<string, (typeof DECISION_QUERY)[number]> = {
  amount: "amount_usd",
  price: "amount_usd",
  priceusd: "amount_usd",
  cost: "amount_usd",
  chain: "network",
  chainid: "network",
  caip2: "network",
  buyer: "payer",
  wallet: "payer",
  payeraddress: "payer",
  resource: "url",
  endpoint: "url",
  dialect: "caller_dialect",
  mindeliveries: "min_l1_deliveries",
  requireallow: "require_vet402_allow",
  score: "include_score",
  maxpertx: "max_per_tx_usd",
};

export function suggestDecisionQuery(plain: string, name: string, values: readonly string[]): string | null {
  return Object.hasOwn(ALIASES, plain) ? ALIASES[plain]! : isSpendLimit(name, values) ? "max_per_tx_usd" : null;
}

export type PayLead = { pay: false; do: "do_not_pay"; answer: string; next: string };

const REFUSED_NEXT: Record<CallerPolicyReason, string> = {
  price_above_ceiling: "Do not pay this price. Find a cheaper seller, or call again with a higher max_per_tx_usd if you accept the price.",
  evidence_unavailable: "vet402 could not read part of its evidence. Ask again in 30 seconds.",
  payee_recommendation_block: "Do not pay this seller. reason_codes and reasons say why.",
  payee_recommendation_not_allow: "Read recommendation and reason_codes. Your rule accepts ALLOW and nothing else.",
  insufficient_delivery_evidence: "vet402 has fewer delivered purchases here than your min_l1_deliveries. Choose another seller, or lower that number.",
};

const LIMIT_NEXT =
  "Call again with max_per_tx_usd (your limit) and amount_usd (the price in the 402), both in USD. Example: ?role=payer&amount_usd=0.007&max_per_tx_usd=0.01";

const lead = (answer: string, next: string): PayLead => ({ pay: false, do: "do_not_pay", answer, next });

/** USD でない単位の名前（max_cents・max_amount_atomic・max_micro_usdc）。値段と大小を比べられない。 */
const OTHER_UNIT = /cents|micro|atomic|units|wei/;

/**
 * 読まなかった 2 つ目の上限が、払おうとしている値段を許すと分かる時だけ true。
 * 単位が USD でない名前と、USD の数と読めない値（0,005 のようなコンマ入りも）は false（止める側）。
 */
function allows(name: string, raw: string, price: number): boolean {
  const usd = /^\s*\$?\s*(\d+(?:\.\d+)?|\.\d+)\s*(?:usdc?)?\s*$/i.exec(raw)?.[1];
  return usd !== undefined && !OTHER_UNIT.test(plainName(name)) && Number(usd) >= price;
}

export function payLead(input: { policy: CallerPolicy | null; params: URLSearchParams }): PayLead | null {
  const reason = input.policy?.verdict === "REFUSE" ? input.policy.reason_codes[0] : undefined;
  if (reason) return lead(`Do not pay. Your own rule refuses this payment: ${reason}.`, REFUSED_NEXT[reason]);
  // 答えに並べる一覧（件数に上限がある）でなく、送られた引数の全部から探す。
  const known: readonly string[] = DECISION_QUERY;
  const price = input.policy?.applied.amount_usd ?? null;
  const ownLimitApplied = price !== null && input.params.has("max_per_tx_usd");
  const dropped = [...input.params.keys()].some(
    // did_you_mean と同じ関数で決める。「上限だと分かっていて止めない」を作らない。
    (k) => !known.includes(k) && suggestDecisionQuery(plainName(k), k, input.params.getAll(k)) === "max_per_tx_usd" &&
      (!ownLimitApplied || input.params.getAll(k).some((v) => !allows(k, v, price))),
  );
  // 名前は文に書かない（文は vet402 の言葉として読まれる）。名前は ignored_query にある。
  if (dropped) return lead("Do not pay on this answer. vet402 does not read one of the limits you sent (see ignored_query), so that limit was not applied.", LIMIT_NEXT);
  if (input.params.has("max_per_tx_usd") && input.policy?.applied.amount_usd === null) {
    return lead("Do not pay on this answer. amount_usd is missing, so your limit was not compared with the price.", LIMIT_NEXT);
  }
  return null;
}

export type SpendingLimitLead = { spending_limit: "none_applied" | "default_applied"; spending_limit_note: string };

/**
 * 使わなかった引数があり、呼び手の決めた max_per_tx_usd が値段と比べられていない時に、名前が何であっても知らせる。
 * 支払いは止めない（読めなかった名前が上限だったのか、vet402 には分からない）。
 * amount_usd だけ送られた時は既定の上限が効いているので、「何も効いていない」とは言わない。
 */
export function spendingLimitLead(input: { policy: CallerPolicy | null; params: URLSearchParams; ignored: number }): SpendingLimitLead | null {
  if (input.ignored === 0) return null;
  const compared = input.policy !== null && input.policy.applied.amount_usd !== null;
  if (compared && input.params.has("max_per_tx_usd")) return null;
  return compared
    ? {
        spending_limit: "default_applied",
        spending_limit_note: `vet402 applied its default limit of ${input.policy!.applied.max_per_tx_usd} USD. To set your own, send max_per_tx_usd with amount_usd.`,
      }
    : { spending_limit: "none_applied", spending_limit_note: "vet402 applied no spending limit. To set one, send max_per_tx_usd with amount_usd." };
}
