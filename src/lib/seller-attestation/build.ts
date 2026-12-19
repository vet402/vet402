import { aggregateProtectEvidence } from "@/lib/protect/evidence";
import { buildAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { loadProtectOutcomesForHost } from "@/lib/protect/outcomes-query";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { resolveSellerPage } from "@/lib/sellers/board";
import type { SellerPageData } from "@/lib/sellers/board";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { readSellerErc8004Binding } from "@/lib/sellers/erc8004-binding";
import {
  SELLER_ATTESTATION_PERIOD_DAYS,
  sellerAttestationApiEnabled,
  sellerAttestationTtlSeconds,
} from "@/lib/seller-attestation/config";
import { vet402EvidenceFromSellerPage, type Vet402EvidenceBlock } from "@/lib/seller-attestation/vet402-evidence";
import { signBytesWithResponseKey } from "@/lib/signing/response-signature";
import { SELLER_ATTESTATION_NEUTRALITY_POLICY_VERSION } from "@/lib/seller-attestation/neutrality";
import { protectEvidencePublicV1, type ProtectEvidencePublicV1 } from "@/lib/seller-attestation/protect-evidence-public";
import { attachSignatureEnvelope, newAttestationId } from "@/lib/seller-attestation/signature-envelope";
import type { SignatureEnvelope } from "@/lib/seller-attestation/signature-envelope";

export type { Vet402EvidenceBlock } from "@/lib/seller-attestation/vet402-evidence";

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

export type BuildSellerAttestationDeps = CheckSellerDeps & {
  sellerPage?: Parameters<typeof resolveSellerPage>[1];
};

export type BuildSellerAttestationOptions = {
  /** When set, vet402_evidence matches check_my_x402_endpoint without a second page read. */
  sellerPageData?: SellerPageData;
};

function responseSigningKeyReady(): boolean {
  return signBytesWithResponseKey(Buffer.from("vet402-attestation-probe", "utf8")) !== null;
}

async function resolveVet402Evidence(
  query: { host: string },
  deps: BuildSellerAttestationDeps,
  options: BuildSellerAttestationOptions | undefined,
): Promise<Vet402EvidenceBlock> {
  if (options?.sellerPageData) return vet402EvidenceFromSellerPage(options.sellerPageData);
  if (deps.sellerPage) {
    try {
      const page = await resolveSellerPage(query.host, deps.sellerPage);
      return vet402EvidenceFromSellerPage(page);
    } catch {
      return vet402EvidenceFromSellerPage({ kind: "none" });
    }
  }
  return vet402EvidenceFromSellerPage({ kind: "none" });
}

async function erc8004AgentIdForHost(host: string): Promise<string | null> {
  const binding = await readSellerErc8004Binding(host);
  if (binding.status !== "ok" || binding.agents.length === 0) return null;
  return binding.agents[0]!.agentId;
}

export async function buildSellerAttestation(
  query: { origin: string; host: string },
  deps: BuildSellerAttestationDeps,
  options?: BuildSellerAttestationOptions,
): Promise<BuildSellerAttestationResult> {
  if (!sellerAttestationApiEnabled()) return { ok: false, reason: "disabled" };
  if (!responseSigningKeyReady()) return { ok: false, reason: "signing_unavailable" };
  const now = new Date();
  const period_end = now.toISOString();
  const period_start = new Date(now.getTime() - SELLER_ATTESTATION_PERIOD_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const ttlSec = sellerAttestationTtlSeconds();
  const expiresAt = new Date(now.getTime() + ttlSec * 1000);

  const vet402_evidence = await resolveVet402Evidence(query, deps, options);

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