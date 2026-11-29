// ============================================================
// L1 の買い直しの枠（refresh lane・2026-11-29）。
//
// 目的: 評判頁の索引の条件（src/lib/sellers/seller-index.ts: 直近 30 日に届いた購入が 1 件以上）を満たす売り手を、
// 途切れさせずに保つ。条件は 30 日で切れるので、届いた日が古い host から順に、切れる前（25 日以上たったもの）を買い直す。
//
// 守ること（お金）:
//  - 既定は無効。L1_REFRESH_MAX_PER_DAY と L1_REFRESH_MAX_USD_PER_DAY の両方が正の値のときだけ動く。
//    壊れた値・負の値・空は 0（無効）に倒す。
//  - 新しい支払い経路を作らない。候補を選ぶだけで、払うのは既存の purchaseOne → reserveSpend（日次 $25・売り手ごと・
//    実績のない売り手・$0.10 超・チェーンの別枠・停止スイッチ・lease・1 件 $1・payTo の確認）をそのまま通る。
//  - この枠の件数と額は UTC 日ごとに数える（台帳の raw_response_meta.selection = 'refresh' の行）。共有の日次枠の内側で、
//    さらに狭い上限としてだけ効く。既存の上限は上げない。
//  - 中立性（docs/economic-capture-design.md）: 並びは「届いた日が古い順」だけ。facilitator・チェーンで並べない。
// ============================================================
import { DAILY_BUDGET_USD } from "./budget";

/** 台帳の raw_response_meta.selection に残す印。 */
export const REFRESH_SELECTION = "refresh" as const;

/** 届いた日からこの日数以上たった host だけを買い直す（索引の窓 30 日の 5 日前）。 */
export const REFRESH_MIN_AGE_DAYS = 25;

/** L1_REFRESH_MAX_PER_DAY の頭打ち（打ち間違いで 1 日に何千件も選ばない）。 */
export const REFRESH_MAX_PER_DAY_CEILING = 500;

const USDC_PER_USD = 1_000_000;

export type RefreshLaneLimits = {
  /** その UTC 日に、この枠で支払う件数の上限。 */
  maxPerDay: number;
  /** その UTC 日に、この枠で支払う額の上限（USDC 基本単位）。共有の日次上限で頭打ち。 */
  maxUnitsPerDay: bigint;
};

function readCount(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const t = raw.trim();
  if (!/^[0-9]{1,6}$/.test(t)) return 0;
  return Math.min(Number(t), REFRESH_MAX_PER_DAY_CEILING);
}

function readUsdUnits(raw: string | undefined): bigint {
  if (raw === undefined) return 0n;
  const t = raw.trim();
  if (!/^[0-9]{1,6}(\.[0-9]{1,6})?$/.test(t)) return 0n;
  const usd = Math.min(Number(t), DAILY_BUDGET_USD);
  if (!Number.isFinite(usd) || usd <= 0) return 0n;
  return BigInt(Math.floor(usd * USDC_PER_USD));
}

/**
 * 環境変数から上限を読む。どちらかが 0・空・壊れた値なら null（枠は無効・候補の問い合わせも出さない）。
 */
export function refreshLaneLimits(env: Record<string, string | undefined> = process.env): RefreshLaneLimits | null {
  const maxPerDay = readCount(env.L1_REFRESH_MAX_PER_DAY);
  const maxUnitsPerDay = readUsdUnits(env.L1_REFRESH_MAX_USD_PER_DAY);
  if (maxPerDay <= 0 || maxUnitsPerDay <= 0n) return null;
  return { maxPerDay, maxUnitsPerDay };
}

/** その UTC 日にこの枠でもう使った分（台帳から読む）。 */
export type RefreshUsage = { paid: number; spentUnits: bigint };

/** バッチの開始時点で、この枠に残っている件数と額。負にはしない。 */
export function refreshRemaining(limits: RefreshLaneLimits, usedToday: RefreshUsage): { count: number; units: bigint } {
  const count = Math.max(0, limits.maxPerDay - Math.max(0, usedToday.paid));
  const left = limits.maxUnitsPerDay - (usedToday.spentUnits > 0n ? usedToday.spentUnits : 0n);
  return { count, units: left > 0n ? left : 0n };
}

export type RefreshGateVerdict = "ok" | "count_cap" | "usd_cap" | "price_unknown" | "closed";

/**
 * 買い直しの候補 1 件を、402 を取りに行く前に通すか。priceUnits はカタログの宣言額（台帳の 6 桁）。読めなければ通さない。
 * 実際に払う額（402 の額）は purchaseOne が署名の前にもう一度この残りと比べる（refreshMaxUnits）。
 */
export function refreshGate(input: {
  remaining: { count: number; units: bigint };
  usedInBatch: RefreshUsage;
  priceUnits: bigint | null;
  closed: boolean;
}): RefreshGateVerdict {
  if (input.closed) return "closed";
  if (input.usedInBatch.paid >= input.remaining.count) return "count_cap";
  if (input.priceUnits === null || input.priceUnits <= 0n) return "price_unknown";
  if (input.usedInBatch.spentUnits + input.priceUnits > input.remaining.units) return "usd_cap";
  return "ok";
}

/** cron の応答に載せる内訳（公開口 publicL1Summary には出さない）。枠が無効の回は summary に載せない。 */
export type L1RefreshSummary = {
  /** 候補 SQL が返した件数。 */
  candidates: number;
  /** この回にこの枠で署名した件数と額。 */
  paid: number;
  spentUnits: string;
  /** 上限・額が読めない・枠を閉じたで見送った件数（402 も取りに行かない・行も書かない）。 */
  capSkipped: number;
  /** バッチ開始時点で、その UTC 日にもう使っていた件数と額。 */
  usedTodayPaid: number;
  usedTodayUnits: string;
};
