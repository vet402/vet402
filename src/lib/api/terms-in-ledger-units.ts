// ============================================================
// 402 の条件と vet402 の記録の照合（POST /api/v1/check/presign と check/batch で共有）。入口: matchTermsInLedgerUnits。
// 規則と語は SDK の matchDeclaredPayTerms。その額の比べ方は桁をそろえないので、402 の額をここで台帳の 6 桁に直してから渡す
// （BNB の USD1 と JPYC は 18 桁、Stellar の USDC は 7 桁）。端数は切り上げる（高い額が同額に見えないように）。
// 桁の分からない資産・XRPL（402 が小数の額）・Hedera（台帳が USD に直した額）・額 0 は比べず price_unverified。
// 届いた購入の条件が無い掲載は、掲載の受取先（facts.payees）と比べる。SDK は eip155 のほかの網の頭を読まないので、その網の受取先だけを
// 住所にして渡す。その網の受取先が掲載に無ければ、違うのではなく比べる物が無い（evidence_unavailable）。
// 額の読めない offer（小数・null・数字でない綴り）も、受取先・資産・方式は比べる（matchOffer）。XRPL の 402 は小数の額がふつう。
// 安い額はどの網でも合う（SDK の Base と同じ）。
// ============================================================
import { ledgerAmountOf, offerAmountOf, type TokenAmount } from "@/lib/answer-summary/amount";
import { amountVsLastPrice } from "@/lib/answer-summary/summary";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { withCanonicalNetwork } from "@/lib/api/accept-network";
import { matchDeclaredPayTerms, normalizeAccept, payeeMatchesDeclared, type TermsAccept, type TermsDecision, type TermsMismatchReason } from "../../../packages/sdk/src/terms-match";

const LEDGER_DECIMALS = 6;

function toLedgerUnits(a: TokenAmount): bigint {
  const scale = 10n ** BigInt(a.decimals - LEDGER_DECIMALS);
  return (a.units + scale - 1n) / scale;
}

/** 掲載の受取先（網:住所、または住所だけ）のうち、この網の物を住所で返す。 */
function listedPayeesOn(decision: TermsDecision, network: string): string[] {
  const { payees } = (decision.facts ?? {}) as { payees?: unknown };
  return (Array.isArray(payees) ? payees : []).flatMap((p) => {
    if (typeof p !== "string") return [];
    const id = /^([a-z0-9-]+:[^:]+):([^:]+)$/i.exec(p);
    return !id ? [p] : canonicalNetworkId(id[1]!) === network ? [id[2]!] : [];
  });
}

/** other_network_delivery がある記録は、条件が無くても別の網では届いている（network-terms.ts）。 */
type LedgerDecision = TermsDecision & { other_network_delivery?: unknown };

function sdkMatch(decision: LedgerDecision, accept: TermsAccept, amount: bigint): TermsMismatchReason[] | null {
  if (!decision.verified_terms) {
    // 条件の記録が無くても、その網で確かめた受取先があれば、それと先に比べる。
    const verified = (Array.isArray(decision.verified_pay_to_by_network) ? decision.verified_pay_to_by_network : []).filter((v) => canonicalNetworkId(v.network) === accept.network);
    if (verified.length > 0) return [verified.some((v) => payeeMatchesDeclared(v.pay_to, accept.payTo, accept.network)) ? "price_unverified" : "payee_unverified_on_rail"];
    if (decision.other_network_delivery && Array.isArray(decision.verified_pay_to_by_network) && decision.verified_pay_to_by_network.length > 0) return ["payee_unverified_on_rail"];
  }
  const read = decision.verified_terms ? decision : { ...decision, facts: { payees: listedPayeesOn(decision, accept.network) } };
  return matchDeclaredPayTerms(read, { ...accept, amount: amount.toString() }, { network: accept.network }, true);
}

/** SDK が比べない Stellar の額を、方式と合わせて見る。受取先は確かめ済み。比べられなければ null でなく理由を返す。 */
function stellarMatch(decision: LedgerDecision, accept: TermsAccept, offer: TokenAmount): TermsMismatchReason[] | null {
  const vt = decision.verified_terms as Record<string, unknown> | null | undefined;
  const comparable =
    vt && vt.network === accept.network && typeof vt.asset === "string" && typeof vt.amount === "string" &&
    (typeof vt.decimals !== "number" || vt.decimals === LEDGER_DECIMALS);
  const vs = comparable ? amountVsLastPrice(offer, ledgerAmountOf(accept.network, vt.asset as string, vt.amount as string)) : "not_compared";
  if (vs === "not_compared") return ["price_unverified"];
  if (typeof vt!.scheme === "string" && vt!.scheme !== accept.scheme) return ["chain_or_asset_mismatch"];
  return vs === "higher" ? ["price_above_declared"] : null;
}

/** null は全部が合う（額は同じか安い）。accept.network は CAIP-2 にそろえてから渡す。 */
export function matchTermsInLedgerUnits(decision: LedgerDecision, accept: TermsAccept): TermsMismatchReason[] | null {
  const offer = offerAmountOf(accept.network, accept.asset, accept.amount);
  if (offer === null || offer.units === 0n) {
    // 額のほかの食い違い（受取先・資産・方式）は、比べられない額でもそのまま言う。
    return sdkMatch(decision, accept, 0n) ?? ["price_unverified"];
  }
  const reasons = sdkMatch(decision, accept, toLedgerUnits(offer));
  const unread = reasons?.length === 1 && reasons[0] === "price_unverified";
  return unread && accept.network.startsWith("stellar:") ? stellarMatch(decision, accept, offer) : reasons;
}

/** offer に書いてある名前。額が読めなくても、文字で書いてある物はそのまま読む。 */
export type OfferNames = { scheme: string | null; network: string | null; asset: string | null; payTo: string | null };
export type ReadOffer = { accept: TermsAccept | null; names: OfferNames };

/** 402 の offer を読む。accept は 4 つの条件と方式が全部読めた時だけ（額は 10 進の整数。BigInt を投げさせない）。 */
export function readOffer(raw: unknown): ReadOffer {
  const canonical = withCanonicalNetwork(raw);
  const rec = (typeof canonical === "object" && canonical !== null ? canonical : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  const accept = normalizeAccept(canonical);
  return {
    accept: accept && /^[0-9]+$/.test(accept.amount) ? accept : null,
    names: { scheme: text(rec.scheme), network: accept?.network || text(rec.network), asset: text(rec.asset), payTo: text(rec.payTo) },
  };
}

const NOT_ABOUT_AMOUNT: readonly TermsMismatchReason[] = ["payee_mismatch", "payee_unverified_on_rail", "chain_or_asset_mismatch"];

/** 額の読める offer も読めない offer も、同じ記録と比べる。読めない offer は合うとは言わず、受取先・資産・方式の違いだけを言う。 */
export function matchOffer(decision: LedgerDecision, offer: ReadOffer): TermsMismatchReason[] | null {
  if (offer.accept) return matchTermsInLedgerUnits(decision, offer.accept);
  const { scheme, network, asset, payTo } = offer.names;
  if (!network || !payTo) return ["evidence_unavailable"];
  const recorded = (decision.verified_terms as { scheme?: unknown } | null | undefined)?.scheme;
  const found = sdkMatch(decision, { scheme: scheme ?? (typeof recorded === "string" ? recorded : "exact"), network, asset: asset ?? "", payTo, amount: "0" }, 0n) ?? [];
  const differs = found.filter((r) => NOT_ABOUT_AMOUNT.includes(r));
  return differs.length > 0 ? differs : ["evidence_unavailable"];
}
