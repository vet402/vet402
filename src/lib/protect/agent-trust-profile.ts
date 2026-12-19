import { getDb } from "@/lib/db/client";
import { decide } from "@/lib/decision/decide";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { endpointsByDomain, endpointsByPayee } from "@/lib/resolve/lookup";
import { payeeId } from "@/lib/ids/canonical";
import { parseAgentId } from "@/lib/chain/client";
import { resolveAgentPayTargets } from "@/lib/erc8004-check/payto";
import { protectOriginKeyFromOriginParam, protectOriginKeyFromUrl } from "@/lib/protect/origin-key";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { signAgentTrustProfile } from "@/lib/protect/agent-trust-sign";
import {
  adjustRecommendationWithProtect,
  buildProtectSellerContext,
} from "@/lib/protect/request-evidence";
import type { Recommendation } from "@/lib/decision/rules";

export type AgentTrustQuery = {
  agentId?: string | null;
  origin?: string | null;
  payTo?: string | null;
  chain?: string;
};

export type AgentTrustIdentity = {
  kind: "erc8004_agent_id" | "origin" | "pay_to" | "concordium_cis8004";
  value: string;
  verification_basis:
    | "registry_agent_wallet_match"
    | "well_known_seller_binding"
    | "payment_proof_tx_match"
    | "concordium_registry";
  protect_seller_binding: boolean;
};

export type AgentTrustListing = {
  url: string;
  verdict: "ALLOW" | "WARN" | "BLOCK" | "UNKNOWN";
  reason_codes: string[];
  protect_supported: boolean;
  protect_adjusted_lower_bound: number | null;
};

function worstVerdict(a: Recommendation | "UNKNOWN", b: Recommendation | "UNKNOWN"): Recommendation | "UNKNOWN" {
  const rank = (v: Recommendation | "UNKNOWN") =>
    v === "BLOCK" ? 3 : v === "WARN" ? 2 : v === "ALLOW" ? 1 : 0;
  return rank(a) >= rank(b) ? a : b;
}

export async function buildAgentTrustProfile(
  query: AgentTrustQuery,
): Promise<Record<string, unknown> | { error: string }> {
  const chain = query.chain?.trim() || "eip155:8453";
  const agentIdRaw = query.agentId?.trim() || null;
  const originRaw = query.origin?.trim() || null;
  const payToRaw = query.payTo?.trim() || null;
  if (!agentIdRaw && !originRaw && !payToRaw) {
    return { error: "missing_query" };
  }
  const db = getDb();
  if (!db) return { error: "temporarily_unavailable" };

  const identities: AgentTrustIdentity[] = [];
  const hostKeys = new Set<string>();

  if (originRaw) {
    const key = protectOriginKeyFromOriginParam(originRaw);
    if (key) hostKeys.add(key);
    identities.push({
      kind: "origin",
      value: originRaw,
      verification_basis: "well_known_seller_binding",
      protect_seller_binding: false,
    });
  }
  if (payToRaw && /^0x[0-9a-fA-F]{40}$/.test(payToRaw)) {
    identities.push({
      kind: "pay_to",
      value: payToRaw.toLowerCase(),
      verification_basis: "payment_proof_tx_match",
      protect_seller_binding: false,
    });
  }
  if (agentIdRaw) {
    const id = parseAgentId(agentIdRaw);
    if (id === null) return { error: "invalid_agent_id" };
    identities.unshift({
      kind: "erc8004_agent_id",
      value: agentIdRaw,
      verification_basis: "registry_agent_wallet_match",
      protect_seller_binding: false,
    });
    const chainId = chain === "eip155:8453" ? 8453 : 0;
    if (chainId > 0) {
      const targets = await resolveAgentPayTargets(id, chainId);
      for (const payTo of [targets.vet402PayTo, targets.owner, targets.agentWallet]) {
        if (!payTo) continue;
        identities.push({
          kind: "pay_to",
          value: payTo.toLowerCase(),
          verification_basis: "registry_agent_wallet_match",
          protect_seller_binding: false,
        });
      }
    }
  }

  const endpointRefs: Awaited<ReturnType<typeof endpointsByDomain>> = [];
  for (const host of hostKeys) {
    endpointRefs.push(...(await endpointsByDomain(host, 50)));
  }
  if (payToRaw && /^0x[0-9a-fA-F]{40}$/.test(payToRaw)) {
    try {
      const pid = payeeId(chain, payToRaw);
      endpointRefs.push(...(await endpointsByPayee(pid, 50)));
    } catch {
      /* ignore invalid payee id */
    }
  }
  if (agentIdRaw) {
    const id = parseAgentId(agentIdRaw);
    if (id !== null) {
      const chainId = chain === "eip155:8453" ? 8453 : 0;
      if (chainId > 0) {
        const targets = await resolveAgentPayTargets(id, chainId);
        for (const payTo of [targets.vet402PayTo, targets.owner, targets.agentWallet]) {
          if (!payTo) continue;
          try {
            const pid = payeeId(chain, payTo);
            endpointRefs.push(...(await endpointsByPayee(pid, 30)));
          } catch {
            continue;
          }
        }
      }
    }
  }

  const seenUrl = new Set<string>();
  const listings: AgentTrustListing[] = [];
  let overall: Recommendation | "UNKNOWN" = "UNKNOWN";
  let deliveredSum = 0;
  let judgedSum = 0;
  let protectQualified = 0;

  for (const ep of endpointRefs) {
    if (seenUrl.has(ep.canonical_url)) continue;
    seenUrl.add(ep.canonical_url);
    if (listings.length >= 100) break;
    const decision = await decide({
      role: "payer",
      observatoryId: ep.observatory_id,
      operatorBlacklist: false,
      skipScore: true,
      callerMaterial: null,
    });
    if (!decision) {
      listings.push({
        url: ep.canonical_url,
        verdict: "UNKNOWN",
        reason_codes: [],
        protect_supported: false,
        protect_adjusted_lower_bound: null,
      });
      continue;
    }
    const facts = decision.facts as {
      l1: { n_delivered: number; n_attempts: number };
    };
    const delivery = {
      delivered: facts.l1.n_delivered,
      paid: facts.l1.n_attempts,
      unseen: decision.l1_result_unseen ?? 0,
    };
    const blendOn = protectRankingBlendEnabled();
    const adjusted = blendOn
      ? await adjustRecommendationWithProtect({
          canonicalUrl: ep.canonical_url,
          recommendation: decision.recommendation,
          reason_codes: decision.reason_codes,
          vet402Delivered30d: delivery.delivered,
          vet402PaidAttempts30d: delivery.paid,
          vet402ResultUnseen30d: delivery.unseen,
        })
      : {
          recommendation: decision.recommendation,
          reason_codes: [...decision.reason_codes],
          protect_evidence: null,
        };
    const ctx = blendOn
      ? await buildProtectSellerContext({
          canonicalUrl: ep.canonical_url,
          vet402Delivered30d: delivery.delivered,
          vet402PaidAttempts30d: delivery.paid,
          vet402ResultUnseen30d: delivery.unseen,
        })
      : null;
    const judgedForLb = findJudgedAttempts({
      paidAttempts30d: delivery.paid,
      resultUnseen30d: delivery.unseen,
    });
    const lb =
      ctx?.rankingLowerBound ??
      (judgedForLb > 0 ? wilsonLower(delivery.delivered, judgedForLb) : null);
    if (ctx?.evidence.status === "qualified") protectQualified += 1;
    const judged = findJudgedAttempts({ paidAttempts30d: delivery.paid, resultUnseen30d: delivery.unseen });
    if (judged > 0) {
      deliveredSum += delivery.delivered;
      judgedSum += judged;
    }
    overall = worstVerdict(overall, adjusted.recommendation);
    listings.push({
      url: ep.canonical_url,
      verdict: adjusted.recommendation,
      reason_codes: adjusted.reason_codes,
      protect_supported: ctx?.protectSupported ?? false,
      protect_adjusted_lower_bound: lb,
    });
    const host = protectOriginKeyFromUrl(ep.canonical_url);
    if (host) hostKeys.add(host);
  }

  const delivered_rate_30d = judgedSum > 0 ? Math.round((deliveredSum / judgedSum) * 1_000_000) / 1_000_000 : null;
  const aggregateWilson = judgedSum > 0 ? wilsonLower(deliveredSum, judgedSum) : null;

  const unsigned = {
    type: "agent_trust_profile.v1" as const,
    query: {
      agentId: agentIdRaw,
      chain,
      origin: originRaw,
      payTo: payToRaw ? payToRaw.toLowerCase() : null,
    },
    identities: identities.slice(0, 32),
    listings,
    erc8004_feedback_summary: {
      verified_paid: null,
      mismatch: null,
      no_proof: null,
      unfetchable: null,
    },
    aggregate: {
      overall_verdict: overall,
      delivered_rate_30d,
      wilson_lower_bound: aggregateWilson,
      protect_qualified_listings: protectQualified,
    },
    next_action: {
      action_kind: "call_mcp_tool" as const,
      mcp_tool: "check_x402_seller" as const,
      mcp_args:
        listings[0]?.url != null ? { url: listings[0].url } : originRaw ? { url: `https://${protectOriginKeyFromOriginParam(originRaw) ?? "unknown"}/` } : null,
      sdk_call: null,
      protect_recommended: protectQualified > 0,
      reason_code: protectQualified > 0 ? "eligible" : "seller_not_registered",
    },
  };

  return signAgentTrustProfile(unsigned) ?? { error: "signing_unavailable" };
}