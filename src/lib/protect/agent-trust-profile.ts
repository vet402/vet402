import { getDb } from "@/lib/db/client";
import { decide, type DecideRequest } from "@/lib/decision/decide";
import type { DecisionResult } from "@/lib/decision/decide";
import {
  ManualListLookupSession,
  sellerWalletsForManualList,
} from "@/lib/decision/manual-list-enforce";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { endpointsByDomain, endpointsByPayee } from "@/lib/resolve/lookup";
import { payeeId } from "@/lib/ids/canonical";
import { parseAgentId } from "@/lib/chain/client";
import { resolveAgentPayTargets } from "@/lib/erc8004-check/payto";
import { protectOriginKeyFromOriginParam, protectOriginKeyFromUrl } from "@/lib/protect/origin-key";
import { agentTrustProfileEnabled, protectRankingBlendEnabled } from "@/lib/protect/config";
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
  protect_adjusted_lower_bound: number;
};

export type AgentTrustProfileOpts = {
  decide?: (req: DecideRequest) => Promise<DecisionResult | null>;
  manualListSession?: ManualListLookupSession;
};

function worstVerdict(a: Recommendation | "UNKNOWN", b: Recommendation | "UNKNOWN"): Recommendation | "UNKNOWN" {
  const rank = (v: Recommendation | "UNKNOWN") =>
    v === "BLOCK" ? 3 : v === "WARN" ? 2 : v === "ALLOW" ? 1 : 0;
  return rank(a) >= rank(b) ? a : b;
}

function lowerBoundNumber(lb: number | null): number {
  return lb ?? 0;
}

const EMPTY_ERC8004_FEEDBACK = {
  verified_paid: 0,
  mismatch: 0,
  no_proof: 0,
  unfetchable: 0,
} as const;

export async function buildAgentTrustProfile(
  query: AgentTrustQuery,
  opts?: AgentTrustProfileOpts,
): Promise<Record<string, unknown> | { error: string }> {
  if (!agentTrustProfileEnabled()) {
    return { error: "agent_trust_profile_disabled" };
  }

  const chain = query.chain?.trim() || "eip155:8453";
  const agentIdRaw = query.agentId?.trim() || null;
  const originRaw = query.origin?.trim() || null;
  const payToRaw = query.payTo?.trim() || null;
  if (!agentIdRaw && !originRaw && !payToRaw) {
    return { error: "missing_query" };
  }
  const db = getDb();
  if (!db) return { error: "temporarily_unavailable" };

  const hostKeys = new Set<string>();
  if (originRaw) {
    const key = protectOriginKeyFromOriginParam(originRaw);
    if (key) hostKeys.add(key);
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
    if (id === null) return { error: "invalid_agent_id" };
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

  const decideFn = opts?.decide ?? decide;
  const session = opts?.manualListSession ?? new ManualListLookupSession();

  const seenUrl = new Set<string>();
  const listingCandidates: Array<{
    ep: (typeof endpointRefs)[number];
  }> = [];
  for (const ep of endpointRefs) {
    if (seenUrl.has(ep.canonical_url)) continue;
    seenUrl.add(ep.canonical_url);
    if (listingCandidates.length >= 100) break;
    listingCandidates.push({ ep });
  }

  const neutralByObs = new Map<string, DecisionResult | null>();
  const walletsForBatch = new Set<string>();
  for (const { ep } of listingCandidates) {
    const neutral = await decideFn({
      role: "payer",
      observatoryId: ep.observatory_id,
      operatorBlacklist: false,
      skipScore: true,
      callerMaterial: null,
    });
    neutralByObs.set(ep.observatory_id, neutral);
    if (neutral) {
      for (const w of sellerWalletsForManualList(ep, neutral)) walletsForBatch.add(w);
    }
  }
  if (walletsForBatch.size > 0) {
    await session.ensurePolicies(undefined, [...walletsForBatch]);
  }

  const listings: AgentTrustListing[] = [];
  let overall: Recommendation | "UNKNOWN" = "UNKNOWN";
  let deliveredSum = 0;
  let judgedSum = 0;
  let protectQualified = 0;
  let anyProtectSupportedListing = false;

  for (const { ep } of listingCandidates) {
    const neutral = neutralByObs.get(ep.observatory_id) ?? null;
    let decision = neutral;
    if (neutral && (await session.isSellerBlacklisted(undefined, sellerWalletsForManualList(ep, neutral)))) {
      decision = await decideFn({
        role: "payer",
        observatoryId: ep.observatory_id,
        operatorBlacklist: true,
        skipScore: true,
        callerMaterial: null,
      });
    }
    if (!decision) {
      listings.push({
        url: ep.canonical_url,
        verdict: "UNKNOWN",
        reason_codes: [],
        protect_supported: false,
        protect_adjusted_lower_bound: 0,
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
    const ctx = blendOn
      ? await buildProtectSellerContext({
          canonicalUrl: ep.canonical_url,
          vet402Delivered30d: delivery.delivered,
          vet402PaidAttempts30d: delivery.paid,
          vet402ResultUnseen30d: delivery.unseen,
        })
      : null;
    const adjusted = blendOn
      ? await adjustRecommendationWithProtect({
          canonicalUrl: ep.canonical_url,
          recommendation: decision.recommendation,
          reason_codes: decision.reason_codes,
          vet402Delivered30d: delivery.delivered,
          vet402PaidAttempts30d: delivery.paid,
          vet402ResultUnseen30d: delivery.unseen,
          ctx,
        })
      : {
          recommendation: decision.recommendation,
          reason_codes: [...decision.reason_codes],
          protect_evidence: null,
        };
    const judgedForLb = findJudgedAttempts({
      paidAttempts30d: delivery.paid,
      resultUnseen30d: delivery.unseen,
    });
    const lb =
      ctx?.rankingLowerBound ??
      (judgedForLb > 0 ? wilsonLower(delivery.delivered, judgedForLb) : null);
    if (ctx?.evidence.status === "qualified") protectQualified += 1;
    if (ctx?.protectSupported) anyProtectSupportedListing = true;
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
      protect_adjusted_lower_bound: lowerBoundNumber(lb),
    });
    const host = protectOriginKeyFromUrl(ep.canonical_url);
    if (host) hostKeys.add(host);
  }

  const identities: AgentTrustIdentity[] = [];
  let identityResolutionImplemented = false;
  if (agentIdRaw) {
    const id = parseAgentId(agentIdRaw);
    if (id !== null) {
      const chainId = chain === "eip155:8453" ? 8453 : 0;
      if (chainId > 0) {
        const targets = await resolveAgentPayTargets(id, chainId);
        identityResolutionImplemented = true;
        const binding = anyProtectSupportedListing;
        identities.push({
          kind: "erc8004_agent_id",
          value: agentIdRaw,
          verification_basis: "registry_agent_wallet_match",
          protect_seller_binding: binding,
        });
        for (const payTo of [targets.vet402PayTo, targets.owner, targets.agentWallet]) {
          if (!payTo) continue;
          identities.push({
            kind: "pay_to",
            value: payTo.toLowerCase(),
            verification_basis: "registry_agent_wallet_match",
            protect_seller_binding: binding,
          });
        }
      }
    }
  }

  const delivered_rate_30d = judgedSum > 0 ? Math.round((deliveredSum / judgedSum) * 1_000_000) / 1_000_000 : null;
  const aggregateWilson = judgedSum > 0 ? wilsonLower(deliveredSum, judgedSum) : 0;

  const profileReason =
    identities.length === 0 && !identityResolutionImplemented
      ? "identity_resolution_not_implemented"
      : protectQualified > 0
        ? "eligible"
        : "seller_not_registered";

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
    erc8004_feedback_summary: { ...EMPTY_ERC8004_FEEDBACK },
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
        listings[0]?.url != null
          ? { url: listings[0].url }
          : originRaw
            ? { url: `https://${protectOriginKeyFromOriginParam(originRaw) ?? "unknown"}/` }
            : null,
      sdk_call: null,
      protect_recommended: protectQualified > 0,
      reason_code: profileReason,
    },
  };

  return signAgentTrustProfile(unsigned) ?? { error: "signing_unavailable" };
}