// ============================================================
// 渡された offer が記録と合うかを 3 つに分ける（presign・check/batch・MCP check_x402_seller で共有・2026-12-29）。入口: offersFit。
//   match        1 つでも合う
//   mismatch     違うと言える: 受取先・資産・方式が違う、額が高い、その網で確かめた受取先が別にある
//   not_checked  比べていない: その網で届いた購入が無い・額を比べられない（XRPL・Hedera など）・条件の記録が無い・読めない
// 1 つも合わない時、mismatch が 1 つでもあれば mismatch。比べていない事を、売り手の悪い印のように言わないため。
// 比べる規則は SDK の matchDeclaredPayTerms（terms-in-ledger-units.ts）。ここではその理由の語を分けるだけ。
// ============================================================
import { purchasesUnread } from "@/lib/decision/network-terms";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { amountUnreadable } from "./amount";

export type OfferFit = "match" | "mismatch" | "not_checked";
/** 1 つの offer と、照合が返した理由の語（合えば空）。 */
export type OfferRow = { network: string | null; asset: string | null; reason_codes: readonly string[] };
export type OfferRecord = {
  verified_terms: { network: string; asset: string } | null;
  verified_pay_to_by_network: readonly { network: string }[];
  /** ある時、条件が null なのは聞かれた網の条件だけが無いから（network-terms.ts）。 */
  other_network_delivery?: unknown;
  /** 名指しの網に掲載が無い。 */
  network_unmatched?: unknown;
};

const CLEAR = new Set(["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"]);

export function networkHasVerifiedPayee(network: string | null, rec: OfferRecord): boolean {
  const net = network ? canonicalNetworkId(network) : null;
  return rec.verified_pay_to_by_network.some((v) => canonicalNetworkId(v.network) === net);
}

export function offerFit(row: OfferRow, rec: OfferRecord): OfferFit {
  if (row.reason_codes.length === 0) return "match";
  if (row.reason_codes.some((c) => CLEAR.has(c))) return "mismatch";
  if (row.reason_codes.includes("payee_unverified_on_rail")) return networkHasVerifiedPayee(row.network, rec) ? "mismatch" : "not_checked";
  const net = row.network ? canonicalNetworkId(row.network) : null;
  const vt = rec.verified_terms;
  // 同じ網で資産が違う時、照合の語は price_unverified になる。
  if (vt && row.asset && !amountUnreadable(net) && canonicalNetworkId(vt.network) === net && row.asset.toLowerCase() !== vt.asset.toLowerCase()) return "mismatch";
  return "not_checked";
}

export function offersFit(rows: readonly OfferRow[], rec: OfferRecord): OfferFit {
  const all = rows.map((r) => offerFit(r, rec));
  return all.includes("match") ? "match" : all.includes("mismatch") ? "mismatch" : "not_checked";
}

function notCheckedReason(row: OfferRow, rec: OfferRecord): string {
  if (amountUnreadable(row.network)) return `it cannot compare amounts on ${publicChainLabel(row.network!)}`;
  const unread = purchasesUnread(rec.other_network_delivery) ? `it could not read its purchases on ${row.network ? publicChainLabel(row.network) : "that network"}` : null;
  if (row.reason_codes.includes("payee_unverified_on_rail")) return unread ?? "it shows no delivered purchase on that network now";
  if (!row.network || !row.asset) return "it could not read the offer";
  if (rec.network_unmatched) return "it has no listing of this URL on that network";
  if (rec.verified_terms === null) return rec.other_network_delivery ? "it cannot compare the price" : "it has no terms on record to compare";
  if (amountUnreadable(rec.verified_terms.network)) return `it cannot compare amounts on ${publicChainLabel(rec.verified_terms.network)}`;
  return row.reason_codes.includes("evidence_unavailable") ? "it could not read the offer" : "it cannot compare the price";
}

/** not_checked の時の 1 文目と理由。判定の語は呼び手が後に足す。 */
export function offerNotCheckedText(rows: readonly OfferRow[], rec: OfferRecord): string {
  const [offer, them] = rows.length === 1 ? ["this offer", "it"] : [`any of the ${rows.length} offers in this 402`, "them"];
  const why = [...new Set(rows.map((r) => notCheckedReason(r, rec)))].join(", and ");
  return `Ask your user before you pay ${offer}. vet402 has not checked ${them}: ${why}.`;
}
