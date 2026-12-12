// ============================================================
// PickVerdictAlternativesInput、rankVerdictAlternativeRows、toVerdictAlternative、pickVerdictAlternatives を export する。
// 入口: PickVerdictAlternativesInput、rankVerdictAlternativeRows、toVerdictAlternative、pickVerdictAlternatives。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import { VERDICT_ALTERNATIVES_MAX, type VerdictAlternative, type VerdictAlternativesIndexRow } from "./types";
import { sameUseAs, type UseMatchKeys } from "./match";

export type PickVerdictAlternativesInput = {
  recommendation: Recommendation | null;
  observatoryId: string | null;
  resourceUrl: string;
  /** Seller host of the checked listing. Other listings on this host are not alternatives. */
  host?: string | null;
  match: UseMatchKeys;
};

/** Delivered count, then latest delivery, then URL. No facilitator, chain, wallet or price term. */
function cmpRow(a: VerdictAlternativesIndexRow, b: VerdictAlternativesIndexRow): number {
  if (b.deliveredCount !== a.deliveredCount) return b.deliveredCount - a.deliveredCount;
  const ta = Date.parse(a.lastDeliveredAt);
  const tb = Date.parse(b.lastDeliveredAt);
  if (Number.isFinite(tb) && Number.isFinite(ta) && tb !== ta) return tb - ta;
  return a.resourceUrl.localeCompare(b.resourceUrl);
}

/**
 * Same-use ALLOW rows with delivery, ranked, one row per seller host, the
 * checked seller's host left out. Empty unless the subject is WARN or BLOCK.
 */
export function rankVerdictAlternativeRows(
  input: PickVerdictAlternativesInput,
  index: { rows: VerdictAlternativesIndexRow[] } | null,
): VerdictAlternativesIndexRow[] {
  if (input.recommendation !== "WARN" && input.recommendation !== "BLOCK") return [];
  if (!index) return [];

  const eligible = index.rows.filter((row) => {
    if (row.recommendation !== "ALLOW") return false;
    if (row.deliveredCount < 1) return false;
    if (input.observatoryId && row.endpointId === input.observatoryId) return false;
    if (row.resourceUrl === input.resourceUrl) return false;
    if (input.host && row.host === input.host) return false;
    return sameUseAs(input.match, row);
  });

  eligible.sort(cmpRow);
  const seen = new Set<string>();
  const out: VerdictAlternativesIndexRow[] = [];
  for (const row of eligible) {
    if (seen.has(row.host)) continue;
    seen.add(row.host);
    out.push(row);
  }
  return out;
}

export function toVerdictAlternative(row: VerdictAlternativesIndexRow): VerdictAlternative {
  return {
    host: row.host,
    resourceUrl: row.resourceUrl,
    network: row.network,
    deliveredCount: row.deliveredCount,
    lastDeliveredAt: row.lastDeliveredAt,
    inputShapeHash: row.inputShapeHash ?? null,
  };
}

export function pickVerdictAlternatives(
  input: PickVerdictAlternativesInput,
  index: { rows: VerdictAlternativesIndexRow[] } | null,
): VerdictAlternative[] {
  return rankVerdictAlternativeRows(input, index).slice(0, VERDICT_ALTERNATIVES_MAX).map(toVerdictAlternative);
}
