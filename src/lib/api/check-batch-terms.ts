// POST /api/v1/check/batch — terms_match の短い語と SDK の TermsMismatchReason の対応（1 か所）。
import { withCanonicalNetwork } from "@/lib/api/accept-network";
import {
  matchDeclaredPayTerms,
  normalizeAccept,
  type TermsAccept,
  type TermsDecision,
  type TermsMismatchReason,
} from "../../../packages/sdk/src/terms-match";

export const BATCH_TERMS_MATCH_VALUES = [
  "match",
  "payto_unverified",
  "amount_above_verified",
  "network_unverified",
  "evidence_unavailable",
  "resource_uncatalogued",
] as const;

export type BatchTermsMatchCategory = (typeof BATCH_TERMS_MATCH_VALUES)[number];

const TERMS_MISMATCH_TO_BATCH: Record<TermsMismatchReason, BatchTermsMatchCategory> = {
  payee_mismatch: "payto_unverified",
  payee_unverified_on_rail: "payto_unverified",
  price_above_declared: "amount_above_verified",
  chain_or_asset_mismatch: "network_unverified",
  evidence_unavailable: "evidence_unavailable",
  price_unverified: "evidence_unavailable",
};

const CATEGORY_PRIORITY: readonly BatchTermsMatchCategory[] = [
  "evidence_unavailable",
  "payto_unverified",
  "amount_above_verified",
  "network_unverified",
];

/** 試験が TermsMismatchReason の全語が表に載っていることを確かめる。 */
export function allTermsMismatchReasonsHaveBatchCategory(): readonly TermsMismatchReason[] {
  const reasons: TermsMismatchReason[] = [
    "payee_mismatch",
    "payee_unverified_on_rail",
    "price_above_declared",
    "chain_or_asset_mismatch",
    "evidence_unavailable",
    "price_unverified",
  ];
  for (const r of reasons) {
    if (TERMS_MISMATCH_TO_BATCH[r] === undefined) {
      throw new Error(`missing batch category for ${r}`);
    }
  }
  return reasons;
}

export function batchTermsMatchCategoryFromReasons(
  reasons: TermsMismatchReason[] | null,
  opts: { unreadableAccept: boolean; uncatalogued: boolean },
): BatchTermsMatchCategory {
  if (opts.unreadableAccept) return "evidence_unavailable";
  if (opts.uncatalogued) return "resource_uncatalogued";
  if (reasons === null || reasons.length === 0) return "match";
  const mapped = reasons.map((r) => TERMS_MISMATCH_TO_BATCH[r]);
  for (const cat of CATEGORY_PRIORITY) {
    if (mapped.includes(cat)) return cat;
  }
  return mapped[0]!;
}

export type BatchItemTermsResult = {
  terms_match: BatchTermsMatchCategory;
  terms_reason_codes: string[];
};

export function batchItemTermsMatch(
  decision: TermsDecision | null,
  acceptRaw: unknown,
): BatchItemTermsResult {
  const accept = normalizeAccept(withCanonicalNetwork(acceptRaw));
  const unreadable =
    accept === null || !/^[0-9]+$/.test(accept?.amount ?? "");
  if (unreadable) {
    return { terms_match: "evidence_unavailable", terms_reason_codes: ["evidence_unavailable"] };
  }
  if (decision === null) {
    return { terms_match: "resource_uncatalogued", terms_reason_codes: ["resource_uncatalogued"] };
  }
  const mismatch = matchDeclaredPayTerms(decision, accept as TermsAccept, { network: accept.network }, true);
  const terms_match = batchTermsMatchCategoryFromReasons(mismatch, {
    unreadableAccept: false,
    uncatalogued: false,
  });
  return { terms_match, terms_reason_codes: mismatch ?? [] };
}