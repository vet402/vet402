import { aggregateProtectEvidence } from "@/lib/protect/evidence";
import { buildAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { loadProtectOutcomesForHost } from "@/lib/protect/outcomes-query";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { checkSeller, type CheckSellerDeps } from "@/lib/mcp/tools";
import { readSellerErc8004Binding } from "@/lib/sellers/erc8004-binding";
import { originToCheckUrl } from "@/lib/protect/trust-view";
import {
  SELLER_ATTESTATION_PERIOD_DAYS,
  SELLER_ATTESTATION_TTL_SECONDS,
  sellerAttestationApiEnabled,
} from "@/lib/seller-attestation/config";
import { SELLER_ATTESTATION_NEUTRALITY_POLICY_VERSION } from "@/lib/seller-attestation/neutrality";
import { protectEvidencePublicV1, type ProtectEvidencePublicV1 } from "@/lib/seller-attestation/protect-evidence-public";
import { attachSignatureEnvelope, newAttestationId } from "@/lib/seller-attestation/signature-envelope";
import type { SignatureEnvelope } from "@/lib/seller-attestation/signature-envelope";

export type Vet402EvidenceBlock = {
  settled: number;
  delivered: number;
  notDelivered: number;
  resultUnseen: number;
  inconclusive4xx: number;
};

export type SellerAttestationV1 = {
  type: "seller_attestation.v1";
  attestation_id: string;
  origin: string;
  period_start: string;
  period_end: string;
  vet402_evidence: Vet402EvidenceBlock;
  protect_evidence: ProtectEvidencePublicV1;
  erc8004_agent_id: string | null;
  neutrality_policy_version: typeof SELLER_ATTESTATION_NEUTRALITY_POLICY_VERSION;
  signature_envelope: SignatureEnvelope;
};

export type BuildSellerAttestationResult =
  | { ok: true; attestation: SellerAttestationV1 }
  | { ok: false; reason: "disabled" | "bad_origin" | "signing_unavailable" };

async function vet402EvidenceForOrigin(
  origin: string,
  host: string,
  deps: CheckSellerDeps,
): Promise<Vet402EvidenceBlock> {
  const url = originToCheckUrl(origin) ?? originToCheckUrl(`https://${host}/`);
  const empty: Vet402EvidenceBlock = {
    settled: 0,
    delivered: 0,
    notDelivered: 0,
    resultUnseen: 0,
    inconclusive4xx: 0,
  };
  if (!url) return empty;
  try {
    const seller = await checkSeller(deps, { url, method: "GET", network: "eip155:8453" });
    const delivery = seller.delivery;
    const settled = delivery?.paid_attempts ?? 0;
    const delivered = delivery?.delivered ?? 0;
    const notDelivered = delivery?.settled_not_delivered ?? 0;
    const resultUnseen = delivery?.result_unseen ?? 0;
    const inconclusive4xx = Math.max(0, settled - delivered - notDelivered - resultUnseen);
    return { settled, delivered, notDelivered, resultUnseen, inconclusive4xx };
  } catch {
    return empty;
  }
}

async function erc8004AgentIdForHost(host: string): Promise<string | null> {
  const binding = await readSellerErc8004Binding(host);
  if (binding.status !== "ok" || binding.agents.length === 0) return null;
  return binding.agents[0]!.agentId;
}

export async function buildSellerAttestation(
  query: { origin: string; host: string },
  deps: CheckSellerDeps,
): Promise<BuildSellerAttestationResult> {
  if (!sellerAttestationApiEnabled()) return { ok: false, reason: "disabled" };
  const now = new Date();
  const period_end = now.toISOString();
  const period_start = new Date(now.getTime() - SELLER_ATTESTATION_PERIOD_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const expiresAt = new Date(now.getTime() + SELLER_ATTESTATION_TTL_SECONDS * 1000);

  const vet402_evidence = await vet402EvidenceForOrigin(query.origin, query.host, deps);

  const affiliatedLists = await buildAffiliatedListsState({ fetchImpl: undefined });
  const outcomes = await loadProtectOutcomesForHost(query.host);
  const judged = findJudgedAttempts({
    paidAttempts30d: vet402_evidence.settled,
    resultUnseen30d: vet402_evidence.resultUnseen,
  });
  const vet402WilsonLb =
    judged > 0 ? Math.round(wilsonLower(vet402_evidence.delivered, judged) * 1_000_000) / 1_000_000 : 0;

  const rawProtect =
    outcomes.ok === true
      ? aggregateProtectEvidence({
          rows: outcomes.rows,
          payerByUnitKey: outcomes.payerByUnitKey,
          observedAt: now,
          vet402WilsonLb: vet402WilsonLb,
          vet402Settled30d: vet402_evidence.settled,
          affiliatedLists,
        })
      : aggregateProtectEvidence({
          rows: [],
          payerByUnitKey: new Map(),
          observedAt: now,
          vet402WilsonLb: vet402WilsonLb,
          vet402Settled30d: vet402_evidence.settled,
          affiliatedLists,
        });

  const protect_evidence = protectEvidencePublicV1(rawProtect);
  const erc8004_agent_id = await erc8004AgentIdForHost(query.host);

  const unsigned = {
    type: "seller_attestation.v1" as const,
    attestation_id: newAttestationId(),
    origin: query.origin,
    period_start,
    period_end,
    vet402_evidence,
    protect_evidence,
    erc8004_agent_id,
    neutrality_policy_version: SELLER_ATTESTATION_NEUTRALITY_POLICY_VERSION,
  };

  const signed = attachSignatureEnvelope(unsigned, { issuedAt: now, expiresAt });
  if (!signed) return { ok: false, reason: "signing_unavailable" };
  return { ok: true, attestation: signed as SellerAttestationV1 };
}