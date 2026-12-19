import { getDb } from "@/lib/db/client";
import { findJudgedAttempts, wilsonLower, type ProtectFindRanking } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import {
  aggregateProtectEvidence,
  selectDeduplicatedRows,
  type ProtectEvidence,
  type ProtectOutcomeRow,
} from "@/lib/protect/evidence";
import {
  buildAffiliatedListsState,
  isAffiliatedForProtect,
  isStaticallyAffiliatedForProtect,
  type AffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import { protectResourceKeyFromCanonicalUrl } from "@/lib/protect/origin-key";
import {
  loadPayerResolutionsForRows,
  loadProtectOutcomesForResourceKey,
  loadProtectOutcomesForResourceKeys,
  type Db,
} from "@/lib/protect/outcomes-read";
import { maybeLogProtectBlendAnomaly } from "@/lib/protect/blend-anomaly";
import { protectConsecutiveFailBlock } from "@/lib/protect/consecutive-fail";
import { applyProtectVerdictAdjust } from "@/lib/protect/verdict-adjust";
import { toPublicProtectEvidence, type PublicProtectEvidence } from "@/lib/protect/evidence-public";
import type { Recommendation } from "@/lib/decision/rules";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

let affiliatedCache: { at: number; state: AffiliatedListsState } | null = null;
const AFFILIATED_CACHE_MS = 60_000;

export async function affiliatedListsForRequest(): Promise<AffiliatedListsState> {
  const now = Date.now();
  if (affiliatedCache && now - affiliatedCache.at < AFFILIATED_CACHE_MS) {
    return affiliatedCache.state;
  }
  const state = await buildAffiliatedListsState();
  affiliatedCache = { at: now, state };
  return state;
}

/** Test hook: pin affiliated list state and skip network fetch. */
export function __resetAffiliatedCacheForTests(): void {
  affiliatedCache = null;
}

export function __setAffiliatedCacheForTests(state: AffiliatedListsState): void {
  affiliatedCache = { at: Date.now(), state };
}

function affiliatedRowExclude(
  lists: AffiliatedListsState,
  payerByUnitKey: ReadonlyMap<string, { payerKey: string | null; unresolved: boolean }>,
): (row: ProtectOutcomeRow) => boolean {
  if (lists == null || !lists.ok) {
    return (row) => {
      const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
      const payer = payerByUnitKey.get(unitKey);
      return isStaticallyAffiliatedForProtect(row.receiver, payer?.payerKey ?? null, row.chain);
    };
  }
  return (row) => {
    const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
    const payer = payerByUnitKey.get(unitKey);
    return isAffiliatedForProtect(row.receiver, payer?.payerKey ?? null, row.paymentInfoHash, lists);
  };
}

function protectSupportedFromRows(
  rows: readonly ProtectOutcomeRow[],
  lists: AffiliatedListsState,
  payerByUnitKey: ReadonlyMap<string, { payerKey: string | null; unresolved: boolean }>,
): boolean {
  const exclude = affiliatedRowExclude(lists, payerByUnitKey);
  return selectDeduplicatedRows(rows, exclude).length > 0;
}

export type ProtectSellerContext = {
  evidence: ProtectEvidence;
  publicEvidence: PublicProtectEvidence;
  rankingLowerBound: number;
  protectSupported: boolean;
  consecutiveFailBlock: boolean;
};

export async function buildProtectSellerContext(params: {
  canonicalUrl: string;
  vet402Delivered30d: number;
  vet402PaidAttempts30d: number;
  vet402ResultUnseen30d: number;
  affiliatedLists?: AffiliatedListsState;
  observedAt?: Date;
  db?: Db | null;
}): Promise<ProtectSellerContext | null> {
  const db = params.db ?? getDb();
  if (!db) return null;
  const resourceKey = protectResourceKeyFromCanonicalUrl(params.canonicalUrl);
  if (!resourceKey) return null;
  const rows = await loadProtectOutcomesForResourceKey(db, resourceKey);
  const payerByUnitKey = await loadPayerResolutionsForRows(db, rows);
  const lists = params.affiliatedLists ?? (await affiliatedListsForRequest());
  const judged = findJudgedAttempts({
    paidAttempts30d: params.vet402PaidAttempts30d,
    resultUnseen30d: params.vet402ResultUnseen30d,
  });
  const vet402WilsonLb = judged > 0 ? wilsonLower(params.vet402Delivered30d, judged) : 0;
  const vet402Settled30d = params.vet402PaidAttempts30d > 0 ? 1 : 0;
  const observedAt = params.observedAt ?? new Date();
  const evidenceInput = {
    rows,
    payerByUnitKey,
    observedAt,
    vet402WilsonLb,
    vet402Settled30d,
    affiliatedLists: lists,
  };
  const evidence = aggregateProtectEvidence(evidenceInput);
  maybeLogProtectBlendAnomaly({ origin: resourceKey, input: evidenceInput });
  const rankingLowerBound =
    evidence.protect_adjusted_lower_bound ?? (judged > 0 ? vet402WilsonLb : 0);
  const exclude = affiliatedRowExclude(lists, payerByUnitKey);
  const consecutiveFailBlock = protectConsecutiveFailBlock({
    rows,
    payerByUnitKey,
    observedAt,
    extraExclude: exclude,
  });
  const protectSupported = protectSupportedFromRows(rows, lists, payerByUnitKey);
  return {
    evidence,
    publicEvidence: toPublicProtectEvidence(evidence),
    rankingLowerBound,
    protectSupported,
    consecutiveFailBlock,
  };
}

export async function protectFindRankingForListings(
  listings: readonly FindListing[],
  affiliatedLists?: AffiliatedListsState,
): Promise<ProtectFindRanking | null> {
  if (!protectRankingBlendEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  const resourceByUrl = new Map<string, string>();
  for (const s of listings) {
    const key = protectResourceKeyFromCanonicalUrl(s.url);
    if (key) resourceByUrl.set(s.url, key);
  }
  const lists = affiliatedLists ?? (await affiliatedListsForRequest());
  const byResource = await loadProtectOutcomesForResourceKeys(db, [...resourceByUrl.values()]);
  const observedAt = new Date();
  const lowerByUrl = new Map<string, number>();
  const supportedByUrl = new Map<string, boolean>();
  for (const s of listings) {
    const resourceKey = resourceByUrl.get(s.url);
    if (!resourceKey) {
      lowerByUrl.set(s.url, wilsonLower(s.delivered30d, findJudgedAttempts(s)));
      supportedByUrl.set(s.url, false);
      continue;
    }
    const rows = byResource.get(resourceKey.toLowerCase()) ?? [];
    const payerByUnitKey = await loadPayerResolutionsForRows(db, rows);
    const judged = findJudgedAttempts(s);
    const vet402WilsonLb = judged > 0 ? wilsonLower(s.delivered30d, judged) : 0;
    const evidenceInput = {
      rows,
      payerByUnitKey,
      observedAt,
      vet402WilsonLb,
      vet402Settled30d: s.paidAttempts30d > 0 ? 1 : 0,
      affiliatedLists: lists,
    };
    const evidence = aggregateProtectEvidence(evidenceInput);
    maybeLogProtectBlendAnomaly({ origin: resourceKey, input: evidenceInput });
    lowerByUrl.set(
      s.url,
      evidence.protect_adjusted_lower_bound ?? (judged > 0 ? vet402WilsonLb : 0),
    );
    supportedByUrl.set(s.url, protectSupportedFromRows(rows, lists, payerByUnitKey));
  }
  return {
    enabled: true,
    lowerBoundFor: (listing) => lowerByUrl.get(listing.url) ?? 0,
    protectSupportedFor: (listing) => supportedByUrl.get(listing.url) ?? false,
  };
}

export async function adjustRecommendationWithProtect(params: {
  canonicalUrl: string;
  recommendation: Recommendation;
  reason_codes: readonly string[];
  vet402Delivered30d: number;
  vet402PaidAttempts30d: number;
  vet402ResultUnseen30d: number;
  ctx?: ProtectSellerContext | null;
}): Promise<{ recommendation: Recommendation; reason_codes: string[]; protect_evidence: PublicProtectEvidence | null }> {
  if (!protectRankingBlendEnabled()) {
    return {
      recommendation: params.recommendation,
      reason_codes: [...params.reason_codes],
      protect_evidence: null,
    };
  }
  let ctx = params.ctx;
  if (ctx === undefined) {
    ctx = await buildProtectSellerContext({
      canonicalUrl: params.canonicalUrl,
      vet402Delivered30d: params.vet402Delivered30d,
      vet402PaidAttempts30d: params.vet402PaidAttempts30d,
      vet402ResultUnseen30d: params.vet402ResultUnseen30d,
    });
  }
  if (!ctx) {
    return {
      recommendation: params.recommendation,
      reason_codes: [...params.reason_codes],
      protect_evidence: null,
    };
  }
  const adjusted = applyProtectVerdictAdjust({
    recommendation: params.recommendation,
    reason_codes: params.reason_codes,
    evidence: ctx.evidence,
    consecutiveFailBlock: ctx.consecutiveFailBlock,
  });
  return {
    ...adjusted,
    protect_evidence: ctx.publicEvidence,
  };
}

/** @internal tests */
export const __protectSupportedFromRowsForTests = protectSupportedFromRows;