// ============================================================
// tier_agg の L1 枠（2026-12-03・/commitments/aggregator-tier）。
//
// 旗 L1_AGG_SCHEDULER=1 かつ agg-tier-config の 4 つが正のときだけ、決済インデックス上位の
// 売り手を runL1Batch の候補の先頭へ足す。払うのは既存の purchaseOne → reserveSpend。
// この枠の当日支出は台帳（raw_response_meta.selection = 'tier_agg'）から数える。
// ============================================================
import { type AggTierConfig, aggTierConfig, aggTierPurchasingOff } from "./agg-tier-config";
import { tierAggSchedulerEnabled } from "./tier-agg-scheduler";

/** 台帳の raw_response_meta.selection に残す印（migration 不要）。 */
export const TIER_AGG_SELECTION = "tier_agg" as const;

const USDC_PER_USD = 1_000_000;

export type TierAggUsage = { paid: number; spentUnits: bigint };

/** 旗と設定の両方が揃ったときだけ。playground の 1 件指定では使わない。 */
export function tierAggActive(env: Record<string, string | undefined> = process.env): AggTierConfig | null {
  if (!tierAggSchedulerEnabled(env)) return null;
  const c = aggTierConfig(env);
  if (aggTierPurchasingOff(c)) return null;
  return c;
}

/** その UTC 日に tier_agg で使ってよい額（USDC 基本単位）。共有の日次上限で頭打ち済みの config を渡す。 */
export function tierAggMaxUnitsPerDay(c: AggTierConfig): bigint {
  if (c.dailyCapUsdc <= 0) return 0n;
  return BigInt(Math.floor(c.dailyCapUsdc * USDC_PER_USD));
}

export function tierAggMaxPriceUnits(c: AggTierConfig): bigint {
  if (c.maxPricePerCallUsdc <= 0) return 0n;
  return BigInt(Math.floor(c.maxPricePerCallUsdc * USDC_PER_USD));
}

/** バッチ開始時点で残っている額。件数の上限は候補 SQL の LIMIT だけ（共有の 1 回上限の内側）。 */
export function tierAggRemaining(c: AggTierConfig, usedToday: TierAggUsage): { units: bigint } {
  const cap = tierAggMaxUnitsPerDay(c);
  const left = cap - (usedToday.spentUnits > 0n ? usedToday.spentUnits : 0n);
  return { units: left > 0n ? left : 0n };
}

export type TierAggGateVerdict = "ok" | "usd_cap" | "price_unknown" | "closed";

export function tierAggGate(input: {
  remaining: { units: bigint };
  usedInBatch: TierAggUsage;
  priceUnits: bigint | null;
  maxPriceUnits: bigint;
  closed: boolean;
}): TierAggGateVerdict {
  if (input.closed) return "closed";
  if (input.priceUnits === null || input.priceUnits <= 0n) return "price_unknown";
  if (input.priceUnits > input.maxPriceUnits) return "price_unknown";
  if (input.usedInBatch.spentUnits + input.priceUnits > input.remaining.units) return "usd_cap";
  return "ok";
}

/** cron の応答に載せる内訳。枠が無効の回は summary に載せない。公開口には出さない。 */
export type L1TierAggSummary = {
  candidates: number;
  paid: number;
  spentUnits: string;
  capSkipped: number;
  usedTodayPaid: number;
  usedTodayUnits: string;
  /** purchaseOne が署名前に返した skipReason（402 の額が枠を超えたときなど）。枠が無効の回は summary 自体が無い。 */
  skipReasons: string[];
};