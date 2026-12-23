// Home verdict sample table: one headline reason per recommendation (2026-12-23).
import type { Recommendation } from "@/lib/decision/rules";
import { blockReasonCodes, type L1Basis } from "@/lib/decision/rules";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";

const isNeutral = (c: string) => (reasonCodeDocOf(c)?.effect ?? "none") === "none";
const isL0Cause = (c: string) => c.startsWith("l0_unverified_");

function decisiveNegatives(
  recommendation: Recommendation,
  codes: readonly string[],
  basis: Pick<L1Basis, "n_paid_undelivered_seller_side_since_last_delivery"> | null,
): string[] {
  if (recommendation === "ALLOW") return [];
  const negatives = codes.filter((c) => !isNeutral(c) && !isL0Cause(c));
  if (recommendation === "WARN") return negatives;
  const block = blockReasonCodes(
    negatives,
    basis ? { n_paid_undelivered_seller_side_since_last_delivery: basis.n_paid_undelivered_seller_side_since_last_delivery } : null,
  );
  return block.length > 0 ? block : negatives;
}

const ALLOW_HEADLINE_ORDER = ["l1_delivered", "l2_conform", "l2_conform_no_required_keys", "l0_pass"] as const;

/** Top reason for the home samples table. Null when no code explains the recommendation. */
export function homeVerdictTopReason(
  recommendation: Recommendation,
  reason_codes: readonly string[],
  basis: Pick<L1Basis, "n_paid_undelivered_seller_side_since_last_delivery"> | null = null,
): string | null {
  if (reason_codes.length === 0) return null;
  if (recommendation === "ALLOW") {
    for (const pref of ALLOW_HEADLINE_ORDER) {
      if (reason_codes.includes(pref)) return pref;
    }
    return reason_codes[0] ?? null;
  }
  const decisive = decisiveNegatives(recommendation, reason_codes, basis);
  // A code the table does not know is shown over a neutral one. A neutral code never stands as the reason for WARN or BLOCK.
  return decisive[0] ?? reason_codes.find((c) => reasonCodeDocOf(c) === null && !isL0Cause(c)) ?? null;
}
