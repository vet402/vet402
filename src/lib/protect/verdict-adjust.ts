import { protectRankingBlendEnabled } from "@/lib/protect/config";
import type { ProtectEvidence } from "@/lib/protect/evidence";
import type { Recommendation } from "@/lib/decision/rules";

const MEASUREMENT_WARN_ONLY = new Set(["l1_not_attempted", "l1_stale", "l1_inconclusive"]);

export type VerdictAdjustInput = {
  recommendation: Recommendation;
  reason_codes: readonly string[];
  evidence: ProtectEvidence;
  consecutiveFailBlock: boolean;
};

export type VerdictAdjustResult = {
  recommendation: Recommendation;
  reason_codes: string[];
};

function hasFailureWarnCode(codes: readonly string[]): boolean {
  return codes.some((c) => !MEASUREMENT_WARN_ONLY.has(c) && (c.startsWith("l1_") || c.startsWith("l0_") || c.startsWith("l2_")));
}

function isMeasurementOnlyWarn(codes: readonly string[]): boolean {
  if (codes.length === 0) return false;
  return codes.every((c) => MEASUREMENT_WARN_ONLY.has(c) || c === "l0_pass");
}

export function applyProtectVerdictAdjust(input: VerdictAdjustInput): VerdictAdjustResult {
  const baseCodes = [...input.reason_codes];
  if (!protectRankingBlendEnabled() || input.evidence.status !== "qualified") {
    return { recommendation: input.recommendation, reason_codes: baseCodes };
  }

  const resolved = input.evidence.resolved_30d ?? 0;
  const passRate = input.evidence.pass_rate_30d ?? 0;
  const wilson = input.evidence.wilson_lower_bound ?? 0;
  let recommendation = input.recommendation;
  const reason_codes = [...baseCodes];

  if (recommendation === "BLOCK") {
    return { recommendation, reason_codes };
  }

  if (
    input.consecutiveFailBlock ||
    (resolved >= 10 && passRate < 0.7)
  ) {
    recommendation = "BLOCK";
    if (!reason_codes.includes("protect_high_failure_rate")) {
      reason_codes.push("protect_high_failure_rate");
    }
    return { recommendation, reason_codes };
  }

  if (recommendation === "ALLOW" && resolved >= 5 && passRate >= 0.7 && passRate < 0.9) {
    recommendation = "WARN";
    if (!reason_codes.includes("protect_degraded_pass_rate")) {
      reason_codes.push("protect_degraded_pass_rate");
    }
    return { recommendation, reason_codes };
  }

  if (
    recommendation === "WARN" &&
    isMeasurementOnlyWarn(baseCodes) &&
    !hasFailureWarnCode(baseCodes) &&
    resolved >= 10 &&
    wilson >= 0.85
  ) {
    recommendation = "ALLOW";
    if (!reason_codes.includes("protect_verified_delivery")) {
      reason_codes.push("protect_verified_delivery");
    }
    return { recommendation, reason_codes };
  }

  return { recommendation, reason_codes: baseCodes };
}