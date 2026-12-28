// ============================================================
// 402 の条件と vet402 の記録の照合（POST /api/v1/check/presign と check/batch で共有）。入口: matchTermsInLedgerUnits。
// 規則と語は SDK の matchDeclaredPayTerms。その額の比べ方は桁をそろえないので、402 の額をここで台帳の 6 桁に直してから渡す
// （BNB の USD1 と JPYC は 18 桁、Stellar の USDC は 7 桁）。端数は切り上げる（高い額が同額に見えないように）。
// 桁の分からない資産・XRPL（402 が小数の額）・Hedera（台帳が USD に直した額）・額 0 は比べず price_unverified。
// 桁を直した額が記録より安い時も price_unverified: 公開済みの SDK の客が新しく通るのは、同額の時だけにする。
// ============================================================
import { ledgerAmountOf, offerAmountOf, type TokenAmount } from "@/lib/answer-summary/amount";
import { amountVsLastPrice } from "@/lib/answer-summary/summary";
import { matchDeclaredPayTerms, type TermsAccept, type TermsDecision, type TermsMismatchReason } from "../../../packages/sdk/src/terms-match";

const LEDGER_DECIMALS = 6;

function toLedgerUnits(a: TokenAmount): bigint {
  const scale = 10n ** BigInt(a.decimals - LEDGER_DECIMALS);
  return (a.units + scale - 1n) / scale;
}

function sdkMatch(decision: TermsDecision, accept: TermsAccept, amount: bigint): TermsMismatchReason[] | null {
  return matchDeclaredPayTerms(decision, { ...accept, amount: amount.toString() }, { network: accept.network }, true);
}

/** 台帳の額との比べ。記録の額が 6 桁と書かれていない時は比べない。 */
function versusRecord(decision: TermsDecision, accept: TermsAccept, offer: TokenAmount): ReturnType<typeof amountVsLastPrice> {
  const vt = decision.verified_terms as Record<string, unknown> | null | undefined;
  if (!vt || typeof vt.amount !== "string" || typeof vt.asset !== "string") return "not_compared";
  if (typeof vt.decimals === "number" && vt.decimals !== LEDGER_DECIMALS) return "not_compared";
  if (typeof vt.network === "string" && vt.network !== accept.network) return "not_compared";
  return amountVsLastPrice(offer, ledgerAmountOf(accept.network, vt.asset, vt.amount));
}

/** null は全部が合う。accept.network は CAIP-2 にそろえてから渡す。 */
export function matchTermsInLedgerUnits(decision: TermsDecision, accept: TermsAccept): TermsMismatchReason[] | null {
  const offer = offerAmountOf(accept.network, accept.asset, accept.amount);
  if (offer === null || offer.units === 0n) {
    // 額のほかの食い違い（受取先・資産・方式）は、比べられない額でもそのまま言う。
    return sdkMatch(decision, accept, 0n) ?? ["price_unverified"];
  }
  const reasons = sdkMatch(decision, accept, toLedgerUnits(offer));
  if (offer.decimals === LEDGER_DECIMALS) return reasons;
  const vs = versusRecord(decision, accept, offer);
  if (reasons === null) return vs === "same" ? null : ["price_unverified"];
  // SDK は Stellar の額を比べない。受取先は確かめ済みなので、方式と額をここで見る。
  if (accept.network.startsWith("stellar:") && reasons.length === 1 && reasons[0] === "price_unverified" && vs !== "not_compared") {
    const scheme = (decision.verified_terms as { scheme?: unknown }).scheme;
    if (typeof scheme === "string" && scheme !== accept.scheme) return ["chain_or_asset_mismatch"];
    if (vs === "higher") return ["price_above_declared"];
    return vs === "same" ? null : reasons;
  }
  return reasons;
}
