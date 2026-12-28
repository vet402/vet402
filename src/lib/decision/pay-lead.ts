// ============================================================
// 判定の答えの先頭に置く「この答えでは払わない」。呼び手自身の上限か規則が断った時と、上限が効いていない時だけ出す。
// 入口: payLead、suggestDecisionQuery、DECISION_QUERY。
// 決まり:
//   - 売り手の判定（recommendation）は書き換えない。ここは呼び手の規則の結果で、別の欄。
//   - 払ってよい時は何も足さない。pay: true とは言わない（呼び手の規則が通っただけで、払う前の確かめは他にもある）。
//   - do・answer・next は、答えの先頭の要約（answer_summary.v1）と同じ名前と同じ語。
// ============================================================
import { echoName, isSpendLimit } from "@/lib/api/ignored-query";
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

export function suggestDecisionQuery(plainName: string, name: string, values: readonly string[]): string | null {
  return Object.hasOwn(ALIASES, plainName) ? ALIASES[plainName]! : isSpendLimit(name, values) ? "max_per_tx_usd" : null;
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

export function payLead(input: { policy: CallerPolicy | null; params: URLSearchParams }): PayLead | null {
  const reason = input.policy?.verdict === "REFUSE" ? input.policy.reason_codes[0] : undefined;
  if (reason) return lead(`Do not pay. Your own rule refuses this payment: ${reason}.`, REFUSED_NEXT[reason]);
  // 答えに並べる一覧（件数に上限がある）でなく、送られた引数の全部から探す。
  const known: readonly string[] = DECISION_QUERY;
  const dropped = [...input.params.keys()].find((k) => !known.includes(k) && isSpendLimit(k, input.params.getAll(k)));
  if (dropped !== undefined) {
    const name = echoName(dropped);
    return lead(`Do not pay on this answer. ${name ? `vet402 does not read ${name}` : "vet402 does not read one of your parameters"}, so your limit was not applied.`, LIMIT_NEXT);
  }
  if (input.params.has("max_per_tx_usd") && input.policy?.applied.amount_usd === null) {
    return lead("Do not pay on this answer. amount_usd is missing, so your limit was not compared with the price.", LIMIT_NEXT);
  }
  return null;
}
