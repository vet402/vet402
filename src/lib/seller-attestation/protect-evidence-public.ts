import type { ProtectEvidence } from "@/lib/protect/evidence";

/** protect_evidence.v1 (spec §3.1(f)) — no ranking-only fields. */
export type ProtectEvidencePublicV1 = {
  status: ProtectEvidence["status"];
  count_bucket: NonNullable<ProtectEvidence["count_bucket"]>;
  resolved_30d: number | null;
  distinct_payers_30d: number | null;
  pass_30d: number | null;
  fail_30d: number | null;
  pass_rate_30d: number | null;
  wilson_lower_bound: number | null;
  fail_breakdown: ProtectEvidence["fail_breakdown"];
  blend_weight: number;
  blend_applied: boolean;
  last_decided_at: string | null;
};

export function protectEvidencePublicV1(evidence: ProtectEvidence): ProtectEvidencePublicV1 {
  const count_bucket = evidence.count_bucket ?? "0";
  return {
    status: evidence.status,
    count_bucket,
    resolved_30d: evidence.resolved_30d,
    distinct_payers_30d: evidence.distinct_payers_30d,
    pass_30d: evidence.pass_30d,
    fail_30d: evidence.fail_30d,
    pass_rate_30d: evidence.pass_rate_30d,
    wilson_lower_bound: evidence.wilson_lower_bound,
    fail_breakdown: evidence.fail_breakdown,
    blend_weight: evidence.blend_weight,
    blend_applied: evidence.blend_applied,
    last_decided_at: evidence.last_decided_at,
  };
}