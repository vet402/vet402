import { protectBlendWpMax, protectRankingBlendEnabled } from "@/lib/protect/config";
import {
  round6,
  summarizeProtectEligible,
  wilsonLbPass,
  type ProtectEvidenceInput,
} from "@/lib/protect/evidence";
import { logServerInfoSafe } from "@/lib/util/log-safe";

const MS_24H = 24 * 60 * 60 * 1000;
const LB_SPIKE = 0.25;
const DISTINCT_SURGE = 5;
const SHARE_LOW = 0.45;
const SHARE_HIGH = 0.5;

export type ProtectBlendAnomalyReason = "lower_bound_spike" | "payer_boundary_surge";

export function protectBlendAnomalyReasonFromDeltas(params: {
  lowerBoundDelta: number;
  distinctPayersDelta: number;
  maxPayerShare30d: number;
}): ProtectBlendAnomalyReason | null {
  if (params.lowerBoundDelta > LB_SPIKE + 1e-12) return "lower_bound_spike";
  if (
    params.distinctPayersDelta >= DISTINCT_SURGE &&
    params.maxPayerShare30d >= SHARE_LOW - 1e-12 &&
    params.maxPayerShare30d <= SHARE_HIGH + 1e-12
  ) {
    return "payer_boundary_surge";
  }
  return null;
}

export function evaluateProtectBlendAnomaly(params: {
  origin: string;
  input: ProtectEvidenceInput;
}): ProtectBlendAnomalyReason | null {
  if (!protectRankingBlendEnabled()) return null;

  const now = params.input.observedAt;
  const curSummary = summarizeProtectEligible(params.input, now);
  const priorSummary = summarizeProtectEligible(
    params.input,
    new Date(now.getTime() - MS_24H),
  );
  if (!curSummary || !priorSummary) return null;

  const curLb = rankingLowerBoundForAnomaly(params.input, now);
  const priorLb = rankingLowerBoundForAnomaly(
    params.input,
    new Date(now.getTime() - MS_24H),
  );
  const lowerBoundDelta = curLb - priorLb;
  const distinctPayersDelta =
    curSummary.distinct_payers_30d - priorSummary.distinct_payers_30d;

  return protectBlendAnomalyReasonFromDeltas({
    lowerBoundDelta,
    distinctPayersDelta,
    maxPayerShare30d: curSummary.max_payer_share_30d,
  });
}

/** Spec 3.1(e): structured log `protect.blend.anomaly` for ops alerting. */
export function maybeLogProtectBlendAnomaly(params: {
  origin: string;
  input: ProtectEvidenceInput;
}): void {
  const reason = evaluateProtectBlendAnomaly(params);
  if (!reason) return;

  const now = params.input.observedAt;
  const curSummary = summarizeProtectEligible(params.input, now)!;
  const priorSummary = summarizeProtectEligible(params.input, new Date(now.getTime() - MS_24H))!;
  const curLb = rankingLowerBoundForAnomaly(params.input, now);
  const priorLb = rankingLowerBoundForAnomaly(params.input, new Date(now.getTime() - MS_24H));

  logServerInfoSafe("protect.blend.anomaly", {
    origin: params.origin,
    reason,
    protect_adjusted_lower_bound: round4(curLb),
    protect_adjusted_lower_bound_prior: round4(priorLb),
    distinct_payers_30d: curSummary.distinct_payers_30d,
    distinct_payers_30d_prior: priorSummary.distinct_payers_30d,
    max_payer_share_30d: round4(curSummary.max_payer_share_30d),
    observed_at: now.toISOString(),
  });
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Same ranking lower bound as find/check use (spec 3.1(c)), including when k-masked. */
function rankingLowerBoundForAnomaly(input: ProtectEvidenceInput, observedAt: Date): number {
  const summary = summarizeProtectEligible(input, observedAt);
  const vet402Wilson = input.vet402WilsonLb ?? 0;
  if (!summary || summary.status !== "qualified" || !protectRankingBlendEnabled()) {
    return vet402Wilson;
  }
  const n = summary.pass_30d + summary.fail_30d;
  const wilson = wilsonLbPass(summary.pass_30d, n);
  const resolved = summary.resolved_30d;
  const w_p = round6(Math.min(protectBlendWpMax(), resolved / (resolved + 50)));
  const vet402Settled = input.vet402Settled30d ?? 0;
  if (vet402Settled > 0) {
    return round6((1 - w_p) * vet402Wilson + w_p * wilson);
  }
  return round6(wilson * (resolved / (resolved + 10)));
}