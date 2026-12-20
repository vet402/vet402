import {
  type AffiliatedListsState,
  isAffiliatedForProtect,
  isStaticallyAffiliatedForProtect,
} from "@/lib/protect/affiliated-lists";
import { networkMatches } from "@/lib/price-reference/bucket-membership";
import {
  selectDeduplicatedRows,
  summarizeProtectEligible,
  type PayerResolution,
  type ProtectOutcomeRow,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

const PROTECT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function filterProtectOutcomesForPriceReference(
  rows: readonly ProtectOutcomeRow[],
  origins: ReadonlySet<string>,
  network: string | null,
  observedAt: Date,
): ProtectOutcomeRow[] {
  const observedMs = observedAt.getTime();
  return rows.filter((row) => {
    if (!origins.has(row.origin)) return false;
    if (!networkMatches(row.chain, network)) return false;
    const decided = Date.parse(row.decidedAt);
    if (!Number.isFinite(decided) || decided > observedMs) return false;
    return observedMs - decided >= 0 && observedMs - decided <= PROTECT_WINDOW_MS;
  });
}

export function filterProtectRowsForOrigins(
  rows: readonly ProtectOutcomeRow[],
  origins: ReadonlySet<string>,
): ProtectOutcomeRow[] {
  return rows.filter((row) => origins.has(row.origin));
}

export function countProtectVerdicts(
  rows: readonly ProtectOutcomeRow[],
  affiliatedLists: Extract<AffiliatedListsState, { ok: true }>,
  payerByUnitKey?: ReadonlyMap<string, PayerResolution>,
): { pass: number; fail: number } {
  const exclude = (row: ProtectOutcomeRow) => {
    const payerKey = payerByUnitKey?.get(normalizedUnitKey(row.paymentInfoHash, row.itemIndex))?.payerKey ?? null;
    return (
      isAffiliatedForProtect(row.receiver, payerKey, row.paymentInfoHash, affiliatedLists) ||
      isStaticallyAffiliatedForProtect(row.receiver, payerKey, row.chain)
    );
  };

  const eligible = selectDeduplicatedRows(rows, exclude);
  let pass = 0;
  let fail = 0;
  for (const row of eligible) {
    if (row.verdict === "pass") pass++;
    else if (row.verdict === "fail") fail++;
  }
  return { pass, fail };
}

export function protectStatsForPriceReference(
  rows: readonly ProtectOutcomeRow[],
  affiliatedLists: AffiliatedListsState,
  payerByUnitKey: ReadonlyMap<string, PayerResolution>,
  observedAt: Date,
): { protectPass: number; protectFail: number; protectRatePublishable: boolean } {
  const summary = summarizeProtectEligible({
    rows,
    payerByUnitKey,
    observedAt,
    affiliatedLists,
  });
  if (!summary || summary.status !== "qualified") {
    return {
      protectPass: summary?.pass_30d ?? 0,
      protectFail: summary?.fail_30d ?? 0,
      protectRatePublishable: false,
    };
  }
  const n = summary.pass_30d + summary.fail_30d;
  return {
    protectPass: summary.pass_30d,
    protectFail: summary.fail_30d,
    protectRatePublishable: n >= 3,
  };
}