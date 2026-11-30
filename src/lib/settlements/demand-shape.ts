// ============================================================
// 売り手の需要の形（情報のみ）。判定・スコアには使わない。
// ============================================================

export type DemandShapeBasis = "amount" | "count";

export type DemandShape = {
  window_days: number;
  distinct_payers: number;
  settlements: number;
  top_payer_amount_share: number | null;
  hhi: number | null;
  repeat_payer_share: number | null;
  excluded_vet402_settlements: number;
  basis: DemandShapeBasis;
  note: "The shape of demand, not a finding of fraud.";
};

export type DemandShapeRow = { payer: string; amountUnits: bigint | null; n: number };

export const DEMAND_SHAPE_NOTE = "The shape of demand, not a finding of fraud." as const;

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

/**
 * 支払者ごとに畳んだ行から需要の形を出す（純関数）。母集団は wash_flag = 'none' の行だけ。
 * excludedTest は除いた vet402 自身（wash_flag test）の件数。
 */
export function demandShapeOf(
  rows: readonly DemandShapeRow[],
  excludedTest: number,
  windowDays = 30,
): DemandShape {
  const settlements = rows.reduce((sum, r) => sum + r.n, 0);
  const distinctPayers = rows.length;
  const empty: DemandShape = {
    window_days: windowDays,
    distinct_payers: distinctPayers,
    settlements,
    top_payer_amount_share: null,
    hhi: null,
    repeat_payer_share: null,
    excluded_vet402_settlements: excludedTest,
    basis: "count",
    note: DEMAND_SHAPE_NOTE,
  };
  if (settlements === 0) return empty;

  const amountUsable = rows.every((r) => r.amountUnits !== null && r.amountUnits >= 0n);
  let basis: DemandShapeBasis = amountUsable ? "amount" : "count";
  let weights: number[];

  if (basis === "amount") {
    const total = rows.reduce((sum, r) => sum + r.amountUnits!, 0n);
    if (total === 0n) {
      basis = "count";
      weights = rows.map((r) => r.n);
    } else {
      weights = rows.map((r) => Number(r.amountUnits!) / Number(total));
    }
  } else {
    weights = rows.map((r) => r.n);
  }

  if (basis === "count") {
    const total = weights.reduce((a, w) => a + w, 0);
    weights = weights.map((w) => w / total);
  }

  const hhi = round4(weights.reduce((sum, s) => sum + s * s, 0));
  const top = round4(Math.max(...weights));
  const repeatPayers = rows.filter((r) => r.n >= 2).length;
  const repeatShare = round4(repeatPayers / distinctPayers);

  return {
    ...empty,
    top_payer_amount_share: top,
    hhi,
    repeat_payer_share: repeatShare,
    basis,
  };
}