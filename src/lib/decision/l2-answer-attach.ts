// ============================================================
// F16: Attach l2_answer_verified / l2_answer_mismatch to payer decisions (record only by default).
// ============================================================
import { storedAnswerFromPurchaseRow } from "@/lib/observatory/answer-check/purchase-row";
import {
  L2_ANSWER_AFFECTS_RECOMMENDATION,
  verifyL2AnswerFromStoredPurchase,
  type L2AnswerResult,
} from "@/lib/observatory/l2-answer";
import type { DecisionResult } from "./decide";
import { explainReasons } from "./reason-explain";
import type { L2AnswerPurchaseRow } from "./l2-answer-row";

export const L2_ANSWER_VERIFIED = "l2_answer_verified" as const;
export const L2_ANSWER_MISMATCH = "l2_answer_mismatch" as const;

export type DecisionL2Answer = {
  scope: L2AnswerResult["scope"];
  outcome: L2AnswerResult["outcome"];
  kind: L2AnswerResult["kind"];
  detail: string | null;
  response_hash: string | null;
};

export function l2AnswerCheckOf(row: L2AnswerPurchaseRow): L2AnswerResult {
  const stored = storedAnswerFromPurchaseRow({
    purchaseId: row.purchaseId,
    endpointKey: row.endpointKey,
    attemptedAt: row.attemptedAt,
    status: row.status,
    httpStatusPaid: row.httpStatusPaid,
    l2Schema: row.l2Schema,
    rawResponseMeta: row.rawResponseMeta,
    challengeDocument: row.challengeDocument,
    catalogDeclaredSchema: row.catalogDeclaredSchema,
    resourceUrl: row.resourceUrl,
  });
  return verifyL2AnswerFromStoredPurchase(stored);
}

export function decisionL2AnswerOf(row: L2AnswerPurchaseRow | null | undefined): DecisionL2Answer | null {
  if (!row) return null;
  const r = l2AnswerCheckOf(row);
  if (r.scope === "out_of_scope") return null;
  const meta =
    typeof row.rawResponseMeta === "object" && row.rawResponseMeta !== null && !Array.isArray(row.rawResponseMeta)
      ? (row.rawResponseMeta as Record<string, unknown>)
      : {};
  const l2 = typeof meta.l2 === "object" && meta.l2 !== null ? (meta.l2 as Record<string, unknown>) : null;
  const responseHash = typeof l2?.responseHash === "string" ? l2.responseHash : null;
  return {
    scope: r.scope,
    outcome: r.outcome,
    kind: r.kind,
    detail: r.detail ?? null,
    response_hash: responseHash,
  };
}

function reasonCodeOf(answer: DecisionL2Answer): string | null {
  if (answer.outcome === "verified") return L2_ANSWER_VERIFIED;
  if (answer.outcome === "mismatch") return L2_ANSWER_MISMATCH;
  return null;
}

/** Add informational reason codes and optional l2_answer block. Recommendation unchanged unless flag is on. */
export function attachL2AnswerToDecision(
  decision: DecisionResult,
  row: L2AnswerPurchaseRow | null | undefined,
): DecisionResult {
  if (decision.role !== "payer") return decision;
  const l2Answer = decisionL2AnswerOf(row);
  if (!l2Answer) return decision;
  const code = reasonCodeOf(l2Answer);
  if (!code) return { ...decision, l2_answer: l2Answer };
  if (decision.reason_codes.includes(code)) return { ...decision, l2_answer: l2Answer };
  const reason_codes = [...decision.reason_codes, code];
  let recommendation = decision.recommendation;
  if (L2_ANSWER_AFFECTS_RECOMMENDATION && code === L2_ANSWER_MISMATCH) {
    recommendation = recommendation === "BLOCK" ? "BLOCK" : "WARN";
  }
  const sellerFacts = decision.facts as import("./types").SellerFacts;
  // Same pattern as seller-refunds.ts: existing explanations (refund host links, L2 purchase links) stay as built.
  // Only the one new reason is explained and appended.
  const added = explainReasons({
    codes: [code],
    role: "payer",
    basis: decision.l1_basis,
    observatoryId: decision.subject.observatory_id,
    verifiedTerms: decision.verified_terms,
    l2: sellerFacts.l2,
    l2PurchaseId: row?.purchaseId ?? null,
  });
  const reasons = [...(decision.reasons ?? []), ...added];
  return { ...decision, recommendation, reason_codes, reasons, l2_answer: l2Answer };
}
