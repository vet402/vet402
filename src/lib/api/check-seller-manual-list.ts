// ============================================================
// 共有 check キャッシュの「後」に、呼び手ごとに名簿を1回だけ当てる。
// ============================================================
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import type { CheckSellerCacheTiming } from "@/lib/api/check-seller-miss-timing";
import type { DecideRequest } from "@/lib/decision/decide";
import type { DecisionResult } from "@/lib/decision/decide";
import {
  ManualListLookupSession,
  applyManualListAfterCache,
  sellerWalletsForManualList,
} from "@/lib/decision/manual-list-enforce";
import { SITE } from "@/lib/mcp/text";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";

const RECORD_PATH = `${SITE}/observatory/e/`;

export function observatoryIdFromRecordUrl(recordUrl: string | null): string | null {
  if (!recordUrl || !recordUrl.startsWith(RECORD_PATH)) return null;
  const id = recordUrl.slice(RECORD_PATH.length);
  return id.length > 0 ? id : null;
}

export function decisionStubFromCheckOutput(out: CheckSellerOutput): DecisionResult {
  return {
    recommendation: out.recommendation ?? "ALLOW",
    reason_codes: [...out.reason_codes],
    reasons: [],
    verified_terms: out.verified_terms,
    verified_pay_to_by_network: out.verified_pay_to_by_network ?? [],
    catalog_pay_to: out.verified_terms?.pay_to ?? null,
    facts: { payees: [] },
    spending_halted: out.spending_halted ?? false,
    evidence_age: out.evidence_age,
    scoredAt: out.as_of,
    rules_version: out.rules_version,
    freshness: out.freshness ?? { l0: null, l1: null, l2: null },
  } as unknown as DecisionResult;
}

export function payeeIdFromCheckOutput(out: CheckSellerOutput): string | null {
  const payTo = out.verified_terms?.pay_to;
  const network = out.verified_terms?.network;
  if (typeof payTo !== "string" || !payTo.startsWith("0x")) return null;
  const net = typeof network === "string" && network.length > 0 ? network : "eip155:8453";
  return `${net}:${payTo}`;
}

function blockOutputWithoutDecide(out: CheckSellerOutput): CheckSellerOutput {
  const reason_codes = [
    "operator_blacklist",
    ...out.reason_codes.filter((code) => code !== "operator_blacklist"),
  ];
  return { ...out, recommendation: "BLOCK", reason_codes };
}

export async function patchOutputFromDecision(
  deps: CheckSellerDeps,
  out: CheckSellerOutput,
  decision: DecisionResult,
): Promise<CheckSellerOutput> {
  const canonicalUrl = out.canonical_url ?? "";
  const vt = decision.verified_terms;
  const patched = {
    ...out,
    recommendation: decision.recommendation,
    reason_codes: [...decision.reason_codes],
    reasons: decision.reasons.map((r) => ({
      code: r.code,
      text: r.text,
      effect: r.effect,
      max_recommendation: r.max_recommendation,
      evidence_status: r.evidence_status,
      evidence: r.evidence.map((e) => ({ kind: e.kind, id: e.id, url: e.url })),
    })),
    spending_halted: decision.spending_halted,
    as_of: decision.scoredAt,
    rules_version: decision.rules_version,
  } as CheckSellerOutput;
  const delivery = patched.delivery;
  const listBlocked = decision.reason_codes.includes("operator_blacklist");
  let finalRecommendation = patched.recommendation!;
  let finalReasonCodes = patched.reason_codes;
  let protectEvidence: unknown = (out as { protect_evidence?: unknown }).protect_evidence;
  if (!listBlocked) {
    const { adjustRecommendationWithProtect } = await import("@/lib/protect/request-evidence");
    const adjusted = await adjustRecommendationWithProtect({
      canonicalUrl,
      recommendation: patched.recommendation!,
      reason_codes: patched.reason_codes,
      vet402Delivered30d: delivery?.delivered ?? 0,
      vet402PaidAttempts30d: delivery?.paid_attempts ?? 0,
      vet402ResultUnseen30d: delivery?.result_unseen ?? 0,
    });
    finalRecommendation = adjusted.recommendation;
    finalReasonCodes = adjusted.reason_codes;
    protectEvidence = adjusted.protect_evidence;
  }
  patched.recommendation = finalRecommendation;
  patched.reason_codes = finalReasonCodes;
  Object.assign(
    patched,
    checkSellerNextFields({
      recommendation: finalRecommendation,
      notInCatalog: false,
      url: canonicalUrl,
      protectSupported: false,
      listingRegistrationStatus: null,
      legacyNext: verdictNextStep(finalRecommendation, finalReasonCodes),
      verifiedAmount: vt?.amount ?? null,
    }),
  );
  return { ...patched, protect_evidence: protectEvidence } as CheckSellerOutput;
}

/** 中立な check 本文に、呼び手の名簿を当てる（共有キャッシュの外）。 */
export async function applyManualListToCheckSellerOutput(
  deps: CheckSellerDeps,
  out: CheckSellerOutput,
  _timing?: CheckSellerCacheTiming, // eslint-disable-line @typescript-eslint/no-unused-vars
): Promise<CheckSellerOutput> {
  return out; // MUTATION
  const extra = deps.extraManualListWallets ?? [];

  if (out.not_in_catalog) {
    if (extra.length === 0) return out;
    const session = deps.manualListSession ?? new ManualListLookupSession();
    if (!(await session.isSellerBlacklisted(deps.apiKeyId, extra))) return out;
    return blockOutputWithoutDecide(out);
  }

  const observatoryId = observatoryIdFromRecordUrl(out.record_url);
  if (!observatoryId) return out;

  const stub = decisionStubFromCheckOutput(out);
  const resource = { payee_id: payeeIdFromCheckOutput(out) };
  const listWallets = new Set(sellerWalletsForManualList(resource, stub));
  for (const row of out.pay_to_flags ?? []) {
    if (row && typeof row === "object" && "pay_to" in row && typeof row.pay_to === "string") {
      listWallets.add(row.pay_to.toLowerCase());
    }
  }
  for (const row of out.verified_pay_to_by_network ?? []) {
    if (row && typeof row === "object" && "pay_to" in row && typeof row.pay_to === "string") {
      listWallets.add(row.pay_to.toLowerCase());
    }
  }
  if (listWallets.size === 0 && out.canonical_url) {
    const resolved = await deps.resolve(
      out.canonical_url,
      out.method ? { method: out.method } : {},
    );
    const payee = resolved.resource?.payee_id ?? null;
    if (payee) {
      for (const w of sellerWalletsForManualList({ payee_id: payee }, stub)) listWallets.add(w);
    }
  }
  if (listWallets.size === 0) return out;
  const session = deps.manualListSession ?? new ManualListLookupSession();
  if (!(await session.isSellerBlacklisted(deps.apiKeyId, [...listWallets, ...extra]))) return out;

  const decideReq = {
    role: "payer" as const,
    observatoryId,
    operatorBlacklist: false,
    callerMaterial: null,
    skipScore: true,
  } satisfies DecideRequest & { observatoryId: string };

  const adjusted = await applyManualListAfterCache(
    deps,
    resource,
    decideReq,
    stub,
    session,
    extra,
    [...listWallets, ...extra],
  );
  if (!adjusted || adjusted === stub) return out;
  return patchOutputFromDecision(deps, out, adjusted);
}