// ============================================================
// 呼び手が渡した 402 の条件が、記録のどれとも合わない時の答え（POST /api/v1/check/presign・POST /api/v1/check/batch・MCP check_x402_seller・2026-12-29）。
// 入口: withOfferVerdict。判定の規則（rules.ts・rules_version）は変えない。答えを組み立てる最後に 1 回だけ通す。
//
//   - 下げるのは ALLOW → WARN だけ。WARN・BLOCK・null は、値も reason_codes も変えない。上げる道は無い。
//   - 元の判定は listing_recommendation にいつも出す。
//   - 渡された out は共有キャッシュの物なので、書き換えずに写す。
// 条件が合うかは、各口が今ある照合（matchDeclaredPayTerms）で決めて渡す。ここでは比べない。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";
import type { NextActionV1Out } from "@/lib/mcp/schemas";

export const OFFER_MISMATCH = "offer_mismatch";

/** openapi・docs・MCP の説明が同じ文を使う（試験が照合する）。 */
export const OFFER_VERDICT_NOTE =
  "listing_recommendation is the verdict on the record, the same as GET /api/v1/check. recommendation is about the offer you sent: when that verdict is ALLOW and no offer matches the record, recommendation is WARN and reason_codes has offer_mismatch. WARN, BLOCK and null stay as they are.";

export const OFFER_MISMATCH_REASON: ReasonExplanation = {
  code: OFFER_MISMATCH,
  text: "The terms you sent are not the terms of a purchase vet402 saw delivered here, or vet402 could not compare them. This is about the offer you hold. listing_recommendation is the verdict on the record.",
  effect: "caps_at_warn",
  max_recommendation: "WARN",
  evidence_status: "none",
  evidence: [],
};

/** 条件が合わない時の、機械が読む次の一手。 */
export const TERMS_MISMATCH_STRUCTURED_NEXT_ACTION: NextActionV1Out = {
  action_kind: "abort",
  mcp_tool: null,
  mcp_args: null,
  sdk_call: null,
  protect_recommended: false,
  reason_code: "terms_mismatch",
};

type Verdict = { recommendation: Recommendation | null; reason_codes: string[] };

export function withOfferVerdict<T extends Verdict>(out: T, noOfferMatches: boolean): T & { listing_recommendation: Recommendation | null } {
  if (!noOfferMatches || out.recommendation !== "ALLOW") return { ...out, listing_recommendation: out.recommendation };
  return { ...out, recommendation: "WARN", listing_recommendation: "ALLOW", reason_codes: [...out.reason_codes, OFFER_MISMATCH] };
}

/** MCP の答え。理由の説明と次の一手も、払わない側にそろえる。next は summary.next。 */
export function withSentOfferVerdict<T extends Verdict & { reasons: ReasonExplanation[]; next_action?: unknown; next_step?: unknown }>(out: T, noOfferMatches: boolean, next: string): T & { listing_recommendation: Recommendation | null } {
  const said = withOfferVerdict(out, noOfferMatches);
  if (said.recommendation === out.recommendation) return said;
  return {
    ...said,
    reasons: [...out.reasons, OFFER_MISMATCH_REASON],
    ...(typeof out.next_action === "string" ? { next_action: next } : typeof out.next_action === "object" && out.next_action !== null ? { next_action: { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION } } : {}),
    ...(typeof out.next_step === "string" ? { next_step: next } : {}),
  };
}
