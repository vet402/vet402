// ============================================================
// 公開の OFAC SDN 一覧に載る受取先が判定文書に出たとき、recommendation を BLOCK にそろえる。
// pay_to_flags は見せるまま。届いた数・元の reason_codes は消さない。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";
import { reasonTextOf } from "@/lib/decision/reason-text";
import type { PayToFlag } from "@/lib/payto-flags/ofac-sdn";

export const PAY_TO_ON_PUBLIC_SANCTIONS_LIST = "pay_to_on_public_sanctions_list" as const;

export function payToSanctionsBlocked(payToFlags: readonly unknown[]): boolean {
  return payToFlags.length > 0;
}

export function withPayToSanctionsBlock<
  T extends { recommendation: Recommendation | null; reason_codes: string[]; pay_to_flags: readonly unknown[] },
>(fields: T): T {
  if (!payToSanctionsBlocked(fields.pay_to_flags)) return fields;
  const reason_codes = fields.reason_codes.includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST)
    ? fields.reason_codes
    : [...fields.reason_codes, PAY_TO_ON_PUBLIC_SANCTIONS_LIST];
  if (fields.recommendation === "BLOCK" && reason_codes === fields.reason_codes) return fields;
  return { ...fields, recommendation: "BLOCK", reason_codes };
}

export function payToSanctionsReasonExplanation(): ReasonExplanation {
  const text =
    reasonTextOf(PAY_TO_ON_PUBLIC_SANCTIONS_LIST) ??
    "A recipient shown on this answer matches an entry on a public sanctions list.";
  return {
    code: PAY_TO_ON_PUBLIC_SANCTIONS_LIST,
    text,
    effect: "sets_block",
    max_recommendation: "BLOCK",
    evidence_status: "none",
    evidence: [],
  };
}

export function mergePayToSanctionsReasons(
  reasons: readonly ReasonExplanation[],
  reason_codes: readonly string[],
): ReasonExplanation[] {
  if (!reason_codes.includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST)) return [...reasons];
  if (reasons.some((r) => r.code === PAY_TO_ON_PUBLIC_SANCTIONS_LIST)) return [...reasons];
  return [...reasons, payToSanctionsReasonExplanation()];
}

export type PayToSanctionsSellerAnswer = {
  recommendation: Recommendation | null;
  reason_codes: string[];
  reasons: ReasonExplanation[];
  pay_to_flags: PayToFlag[] | readonly PayToFlag[];
};

/** check・MCP・presign が使う答え。pay_to_flags が増えたあとでも recommendation を揃える。 */
export function applyPayToSanctionsToSellerAnswer<T extends PayToSanctionsSellerAnswer>(out: T): T {
  const blocked = withPayToSanctionsBlock(out);
  if (blocked.recommendation === out.recommendation && blocked.reason_codes === out.reason_codes) return out;
  return {
    ...out,
    recommendation: blocked.recommendation,
    reason_codes: blocked.reason_codes,
    reasons: mergePayToSanctionsReasons(out.reasons, blocked.reason_codes),
  };
}
