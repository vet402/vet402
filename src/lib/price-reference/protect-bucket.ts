import {
  type AffiliatedListsState,
  buildAffiliatedListsState,
  isAffiliatedForProtect,
  isStaticallyAffiliatedForProtect,
  verifiedEmptyAffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import {
  selectDeduplicatedRows,
  summarizeProtectEligible,
  type PayerResolution,
  type ProtectOutcomeRow,
} from "@/lib/protect/evidence";

export async function loadProtectAffiliatedLists(): Promise<Extract<AffiliatedListsState, { ok: true }>> {
  const state = await buildAffiliatedListsState();
  if (state.ok) return state;
  return verifiedEmptyAffiliatedListsState();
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
): { pass: number; fail: number } {
  const exclude = (row: ProtectOutcomeRow) =>
    isAffiliatedForProtect(row.receiver, null, row.paymentInfoHash, affiliatedLists) ||
    isStaticallyAffiliatedForProtect(row.receiver, null, row.chain);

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