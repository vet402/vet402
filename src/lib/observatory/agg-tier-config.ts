// ============================================================
// vet402 Observatory — aggregator tier settings (2026-11-30・TEN_OUT_OF_TEN A-L2 R3).
//
// まとめ役ティア（tier_agg）の L1 の買い直しに使う設定値。この版では**読むだけ**で、スケジューラーは
// まだ呼ばない（約束文書 /commitments/aggregator-tier を先に公開し、スケジューラーの変更はその後の
// コミットで入れる。A-L2 の受け入れ基準）。
//
// 既定値は今の値: tier_agg 専用の予算は今は無いので、4つとも 0（= 足す購入も支出も無い）。
// 全チェーン共有の日次 $25（budget.ts の DAILY_BUDGET_USD）は変えない。日次の上限はその内側に頭打ちする。
// 金額は Takeshi の承認した値だけを環境変数で入れる（C5）。壊れた値は既定（0）へ倒す。
// ============================================================

import { DAILY_BUDGET_USD } from "./budget";

/** 1 UTC 日に tier_agg の買い直しへ使ってよい上限（USDC）。0 = 使わない。 */
export const L1_AGG_DAILY_CAP_USDC_DEFAULT = 0;
/** tier_agg の 1 回の購入で払ってよい価格の上限（USDC）。0 = 買わない。 */
export const L1_AGG_MAX_PRICE_PER_CALL_USDC_DEFAULT = 0;
/** tier_agg の売り手ごとの L1 の目標周期（時間）。0 = 目標を置かない（今の並びのまま）。 */
export const L1_AGG_TARGET_INTERVAL_H_DEFAULT = 0;
/** 決済インデックスの上位から tier_agg に入れる売り手の数。0 = この経路では誰も入れない。 */
export const AGG_TIER_TOP_N_DEFAULT = 0;

/** 目標周期と上位件数の頭打ち（壊れた大きな値でページと見積もりが崩れないように）。 */
const MAX_TARGET_INTERVAL_H = 24 * 30;
const MAX_TOP_N = 10_000;

export type AggTierConfig = {
  dailyCapUsdc: number;
  maxPricePerCallUsdc: number;
  targetIntervalH: number;
  topN: number;
};

function nonNegative(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** 環境変数から読む。壊れた値・負の値は既定へ倒し、共有の日次上限と互いの上限で頭打ちにする。 */
export function aggTierConfig(env: Record<string, string | undefined> = process.env): AggTierConfig {
  const dailyCapUsdc = Math.min(
    nonNegative(env.L1_AGG_DAILY_CAP_USDC, L1_AGG_DAILY_CAP_USDC_DEFAULT),
    DAILY_BUDGET_USD,
  );
  const maxPricePerCallUsdc = Math.min(
    nonNegative(env.L1_AGG_MAX_PRICE_PER_CALL_USDC, L1_AGG_MAX_PRICE_PER_CALL_USDC_DEFAULT),
    dailyCapUsdc,
  );
  const targetIntervalH = Math.min(
    nonNegative(env.L1_AGG_TARGET_INTERVAL_H, L1_AGG_TARGET_INTERVAL_H_DEFAULT),
    MAX_TARGET_INTERVAL_H,
  );
  const topN = Math.min(Math.floor(nonNegative(env.AGG_TIER_TOP_N, AGG_TIER_TOP_N_DEFAULT)), MAX_TOP_N);
  return { dailyCapUsdc, maxPricePerCallUsdc, targetIntervalH, topN };
}

/** 4 つのどれかが 0 なら、tier_agg の買い直しは何も足さない。 */
export function aggTierPurchasingOff(c: AggTierConfig): boolean {
  return c.dailyCapUsdc === 0 || c.maxPricePerCallUsdc === 0 || c.targetIntervalH === 0 || c.topN === 0;
}

/**
 * 日次の支出の見積もり（A-L2 R4 の式）: Σ(各売り手の 1 回の価格 × 1 日の購入回数)。
 * 1 日の購入回数 = 24 ÷ 目標周期（時間）。価格の上限を超える売り手は買わないので 0 に数える。
 * 日次の上限は掛けない（上限に当たる前の需要を見るための式）。数値は呼び手が実データから渡す。
 */
export function estimateAggDailySpendUsdc(pricesUsdc: readonly number[], c: AggTierConfig): number {
  if (c.targetIntervalH <= 0) return 0;
  const perDay = 24 / c.targetIntervalH;
  let total = 0;
  for (const p of pricesUsdc) {
    if (!Number.isFinite(p) || p <= 0 || p > c.maxPricePerCallUsdc) continue;
    total += p * perDay;
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}
