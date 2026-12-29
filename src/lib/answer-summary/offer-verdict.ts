// ============================================================
// 呼び手が渡した 402 の条件が、記録と違う時・記録と比べられない時の答え（POST /api/v1/check/presign・POST /api/v1/check/batch・MCP check_x402_seller・2026-12-29）。
// 入口: withOfferVerdict。判定の規則（rules.ts・rules_version）は変えない。答えを組み立てる最後に 1 回だけ通す。
//
//   - 下げるのは ALLOW → WARN だけ。WARN・BLOCK・null は、値も reason_codes も変えない。上げる道は無い。
//     例外は、記録の判定が ALLOW で、網の決まり（network_not_delivered）だけで WARN になった答え。値はそのまま、offer の理由を足す。
//   - 元の判定は listing_recommendation にいつも出す。
//   - 渡された out は共有キャッシュの物なので、書き換えずに写す。
//   - 違う（offer_mismatch）と、比べていない（offer_not_checked）を分けて言う。比べていない事は、売り手の悪い印ではない。
// 条件が合うかは offer-fit.ts が 3 つに分けて渡す。ここでは比べない。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import { NETWORK_NOT_DELIVERED } from "./network-cap";
import type { OfferFit } from "./offer-fit";

export const OFFER_MISMATCH = "offer_mismatch";
export const OFFER_NOT_CHECKED = "offer_not_checked";

/** openapi・docs・MCP の説明が同じ文を使う（試験が照合する）。 */
export const OFFER_VERDICT_NOTE =
  "listing_recommendation is the verdict on the record. recommendation is about the offer you sent: when that verdict is ALLOW and no offer matches the record, recommendation is WARN. reason_codes then has offer_mismatch when an offer differs from the record, or offer_not_checked when vet402 could not compare any of them. WARN, BLOCK and null stay as they are. A WARN with network_not_delivered whose listing_recommendation is ALLOW gets the offer code too.";

export const OFFER_MISMATCH_REASON: ReasonExplanation = {
  code: OFFER_MISMATCH,
  text: "The terms you sent are not the terms of a purchase vet402 saw delivered here. This is about the offer you hold. listing_recommendation is the verdict on the record.",
  effect: "caps_at_warn",
  max_recommendation: "WARN",
  evidence_status: "none",
  evidence: [],
};

export const OFFER_NOT_CHECKED_REASON: ReasonExplanation = {
  ...OFFER_MISMATCH_REASON,
  code: OFFER_NOT_CHECKED,
  text: "vet402 could not compare the terms you sent with a delivered purchase. This is no sign against the seller. listing_recommendation is the verdict on the record.",
};

/** 比べていない時の次の一手。summary.next と文字の next_action が同じ文を使う。 */
export const OFFER_NOT_CHECKED_NEXT = "Show your user the network, pay_to and amount, and pay only if they agree. This is no sign against the seller.";

/** 条件が合わない時の、機械が読む次の一手。 */
export const TERMS_MISMATCH_STRUCTURED_NEXT_ACTION: NextActionV1Out = {
  action_kind: "abort",
  mcp_tool: null,
  mcp_args: null,
  sdk_call: null,
  protect_recommended: false,
  reason_code: "terms_mismatch",
};

/** 比べていない時の、機械が読む次の一手。人が決めるまで払わないのは同じ。 */
export const OFFER_NOT_CHECKED_STRUCTURED_NEXT_ACTION: NextActionV1Out = { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION, reason_code: OFFER_NOT_CHECKED };

type Verdict = { recommendation: Recommendation | null; reason_codes: string[]; listing_recommendation?: Recommendation | null };

/** offer の理由を足す答え: ALLOW と、聞かれた網で届いていない事だけで WARN になった ALLOW。 */
export const takesOfferReason = (out: { recommendation: Recommendation | null; reason_codes: readonly string[] }): boolean =>
  out.recommendation === "ALLOW" || (out.recommendation === "WARN" && out.reason_codes.includes(NETWORK_NOT_DELIVERED));

/** fit が null は、条件が足りず比べていない時（判定はそのまま）。 */
export function withOfferVerdict<T extends Verdict>(out: T, fit: OfferFit | null): T & { listing_recommendation: Recommendation | null } {
  if (fit === null || fit === "match" || !takesOfferReason(out)) return { ...out, listing_recommendation: out.listing_recommendation ?? out.recommendation };
  return { ...out, recommendation: "WARN", listing_recommendation: "ALLOW", reason_codes: [...out.reason_codes, fit === "mismatch" ? OFFER_MISMATCH : OFFER_NOT_CHECKED] };
}

/** MCP の答え。理由の説明と次の一手も、払わない側にそろえる。next は summary.next。 */
export function withSentOfferVerdict<T extends Verdict & { reasons: ReasonExplanation[]; next_action?: unknown; next_step?: unknown }>(out: T, fit: OfferFit | null, next: string): T & { listing_recommendation: Recommendation | null } {
  const said = withOfferVerdict(out, fit);
  if (said.reason_codes === out.reason_codes) return said;
  const [reason, action] = fit === "mismatch" ? [OFFER_MISMATCH_REASON, TERMS_MISMATCH_STRUCTURED_NEXT_ACTION] : [OFFER_NOT_CHECKED_REASON, OFFER_NOT_CHECKED_STRUCTURED_NEXT_ACTION];
  return {
    ...said,
    reasons: [...out.reasons, reason],
    ...(typeof out.next_action === "string" ? { next_action: next } : typeof out.next_action === "object" && out.next_action !== null ? { next_action: { ...action } } : {}),
    ...(typeof out.next_step === "string" ? { next_step: next } : {}),
  };
}
