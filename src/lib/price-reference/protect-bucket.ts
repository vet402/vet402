import {
  type AffiliatedListsState,
  buildAffiliatedListsState,
  isAffiliatedForProtect,
  isStaticallyAffiliatedForProtect,
  verifiedEmptyAffiliatedListsState,
} from "@/lib/protect/affiliated-lists";
import { selectDeduplicatedRows, type ProtectOutcomeRow } from "@/lib/protect/evidence";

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