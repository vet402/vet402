import assert from "node:assert/strict";
import type { FindListing } from "@/lib/find/reads";
import { rankFindAlternatives } from "@/lib/find/rank";
import { jobOf } from "@/lib/find/terms";
import type { findSellers } from "@/lib/mcp/tools";

export type FindSellersResult = Awaited<ReturnType<typeof findSellers>>;
export type FindSellersOk = Exclude<
  FindSellersResult,
  "invalid_query" | "invalid_capability_tag" | "invalid_pay_with" | "protect_ranking_blend_disabled"
>;

export function assertFindSellersOk(out: FindSellersResult): asserts out is FindSellersOk {
  assert.notEqual(out, "invalid_query");
  assert.notEqual(out, "invalid_capability_tag");
  assert.notEqual(out, "protect_ranking_blend_disabled");
  assert.notEqual(out, "invalid_pay_with");
}

/** Wilson-only rank on origin/main when protect blend is off (protectRanking hook null). */
export function originMainFindUrlOrder(
  pool: FindListing[],
  query: string,
  excludeUrl: string | null,
  limit: number,
): string[] {
  const job = jobOf(query);
  const ranked = rankFindAlternatives(pool, excludeUrl, limit, job, null);
  return ranked.alternatives.map((s) => s.url);
}

export const ORIGIN_MAIN_HTTP_ALT_KEYS = [
  "url",
  "seller_description",
  "text_source",
  "price_usd",
  "network",
  "delivered_30d",
  "paid_attempts_30d",
  "result_unseen_30d",
  "delivered_rate_pct",
  "last_paid_test_at",
  "record_url",
  "rank",
  "next",
  "call_with",
] as const;

/** Seller row on origin/main after seller_description_untrusted rollout (blend off). */
export const ORIGIN_MAIN_MCP_SELLER_KEYS = [
  "url",
  "seller_description",
  "seller_description_untrusted",
  "text_source",
  "untrusted_seller_text",
  "price_usd",
  "network",
  "delivered_30d",
  "paid_attempts_30d",
  "result_unseen_30d",
  "delivered_rate_pct",
  "wilson_lower_bound",
  "last_attempt_at",
  "record_url",
  // 2026-12-28 に足した欄（flag に関係なく出る）。GET /api/v1/find の行には前からある。
  "call_with",
] as const;

export function pickKeys(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in row) out[k] = row[k];
  }
  return out;
}

export function clearP14TrustFlags(): () => void {
  const prev = {
    blend: process.env.PROTECT_RANKING_BLEND_ENABLED,
    funnel: process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED,
    profile: process.env.AGENT_TRUST_PROFILE_ENABLED,
  };
  process.env.PROTECT_RANKING_BLEND_ENABLED = "false";
  delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
  delete process.env.AGENT_TRUST_PROFILE_ENABLED;
  return () => {
    if (prev.blend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev.blend;
    if (prev.funnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
    else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev.funnel;
    if (prev.profile === undefined) delete process.env.AGENT_TRUST_PROFILE_ENABLED;
    else process.env.AGENT_TRUST_PROFILE_ENABLED = prev.profile;
  };
}