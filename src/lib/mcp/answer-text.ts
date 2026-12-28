// ============================================================
// 道具の答えの text（content）。本文の全部は structuredContent にあり、text は同じ事を短くした JSON 1 行（2026-12-28 F21）。
// 入口: answerText。短くするのは、本文が長い 5 つの道具だけ。ほかの道具（承認・レシート・コードの確認など）は、
// 本文そのものが答えなので、text だけを読む客にも全部を渡す。
// 決まり: 欄の名前と場所は structuredContent と同じにする（next の文が指す欄を、text でも引ける）。
// ============================================================

type Json = Record<string, unknown>;

const FULL = "structuredContent has the full answer.";

const pick = (from: unknown, keys: readonly string[]): Json => {
  const src = (from ?? {}) as Json;
  return Object.fromEntries(keys.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));
};
const rows = (from: unknown, keys: readonly string[], max: number): Json[] => (Array.isArray(from) ? from : []).slice(0, max).map((r) => pick(r, keys));

const SHORT: Record<string, (out: Json) => Json> = {
  check_x402_seller: (o) => ({
    ...pick(o, ["summary", "canonical_url", "recommendation", "reason_codes", "verified_terms", "record_url", "as_of"]),
    ...((o.pay_to_flags as unknown[] | undefined)?.length ? pick(o, ["pay_to_flags"]) : {}),
    ...(typeof o.next_action === "object" && o.next_action !== null ? pick(o, ["next_action"]) : {}),
    ...(o.diagnose_url ? pick(o, ["diagnose_url"]) : {}),
    ...((o.same_resource_listings as unknown[] | undefined)?.length && o.recommendation === null ? pick(o, ["same_resource_listings"]) : {}),
  }),
  check_after_payment: (o) => ({
    ...pick(o, ["summary"]),
    payment: pick(o.payment, ["tx", "status", "asset", "explorer"]),
    refund_basis: o.refund_basis,
    ...pick(o, ["as_of"]),
  }),
  find_x402_sellers: (o) => ({
    ...pick(o, ["note", "known_jobs"]),
    sellers: rows(o.sellers, ["url", "price_usd", "network", "delivered_30d", "paid_attempts_30d", "seller_description", "seller_description_untrusted", "pay_with"], 10),
    untested: rows(o.untested, ["url", "price_usd", "network"], 10),
    ...pick(o, ["next_action", "truncated"]),
  }),
  check_my_x402_endpoint: (o) => ({
    ...pick(o, ["host", "on_record", "l0", "l1", "l1_failure_modes"]),
    listings: rows(o.listings, ["url", "network", "latest_result", "next_purchase_earliest_at"], 5),
    ...pick(o, ["fix_first_url", "notes", "record_url", "truncated"]),
  }),
  gateway_pay_plan: (o) => ({
    ...pick(o, ["address", "can_pay", "next"]),
    balances: pick(o.balances, ["status", "unknown_reason", "total_available_usdc"]),
    sellers: { items: rows((o.sellers as Json | undefined)?.items, ["url", "route", "seller_chain", "price_usdc", "fee_usdc", "payable"], 5) },
    ...pick(o, ["fees_status", "notes"]),
  }),
};

/** 使わなかった引数の印は、どの道具でも先頭に置く。 */
export function answerText(tool: string, out: Json): string {
  const short = SHORT[tool];
  if (!short) return JSON.stringify(out);
  return JSON.stringify({ ...pick(out, ["ignored_arguments", "ignored_note"]), ...short(out), more: FULL });
}
