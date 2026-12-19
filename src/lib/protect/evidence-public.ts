import type { ProtectEvidence } from "@/lib/protect/evidence";

/** MCP / API protect_evidence.v1 (no internal ranking fields). */
export type PublicProtectEvidence = {
  status: ProtectEvidence["status"];
  count_bucket: NonNullable<ProtectEvidence["count_bucket"]> | "0";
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

export function emptyPublicProtectEvidence(): PublicProtectEvidence {
  return {
    status: "no_data",
    count_bucket: "0",
    resolved_30d: null,
    distinct_payers_30d: null,
    pass_30d: null,
    fail_30d: null,
    pass_rate_30d: null,
    wilson_lower_bound: null,
    fail_breakdown: null,
    blend_weight: 0,
    blend_applied: false,
    last_decided_at: null,
  };
}

function publicCountBucket(ev: ProtectEvidence): PublicProtectEvidence["count_bucket"] {
  if (ev.count_bucket != null) return ev.count_bucket;
  if (ev.status === "no_data") return "0";
  return "1-2";
}

export function toPublicProtectEvidence(ev: ProtectEvidence): PublicProtectEvidence {
  return {
    status: ev.status,
    count_bucket: publicCountBucket(ev),
    resolved_30d: ev.resolved_30d,
    distinct_payers_30d: ev.distinct_payers_30d,
    pass_30d: ev.pass_30d,
    fail_30d: ev.fail_30d,
    pass_rate_30d: ev.pass_rate_30d,
    wilson_lower_bound: ev.wilson_lower_bound,
    fail_breakdown: ev.fail_breakdown,
    blend_weight: ev.blend_weight,
    blend_applied: ev.blend_applied,
    last_decided_at: ev.last_decided_at,
  };
}