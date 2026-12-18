// ============================================================
// 売り手枠の終わっていない行を、チェーンで読み直して終わらせる（Pro の pro-open-sweep に当たる）。
// 入口: sweepSellerPlanOpenRows。呼び手: src/app/api/cron/seller-plan-open-rows。
// 注意: Pro の PaymentStore（payment_authorizations）には乗らない。売り手枠は seller_plan_authorizations の別の表で、
// 付与も seller_plan_grants なので、Pro の cron と proRowBlocksNewPayment をそのまま当てられない（2026-12-14 確認）。
// 二重の付与は fulfilled_at が防ぐ。settle の最中の行は minAgeSec より若い間は読まない。
// ============================================================
import { getAddress } from "viem";

import type { ChainResolver } from "@/lib/payments/core/resolve";
import { logServerErrorSafe } from "@/lib/util/log-safe";

import type { SellerAuthRow, SellerPlanStore } from "./seller-plan-store";
import { SELLER_PLAN_PERIOD_DAYS } from "./seller-plan-terms";

export const SELLER_PLAN_SWEEP_MAX_ROWS = 8;
export const SELLER_PLAN_SWEEP_BUDGET_MS = 40_000;
/** received・settling の行は、この秒数より古いときだけ読む（settle の最中の行を奪わない）。 */
export const SELLER_PLAN_SWEEP_MIN_AGE_SEC = 120;

export type SellerPlanSweepResult = {
  examined: number;
  settled: number;
  failed: number;
  granted: number;
  skippedBudget: number;
  rowErrors: number;
};

export type SellerPlanSweepDeps = {
  store: SellerPlanStore;
  resolver: ChainResolver;
  isOwnWallet: (payer: string) => Promise<boolean>;
  now?: () => number;
  maxRows?: number;
  budgetMs?: number;
};

function chainAuth(row: SellerAuthRow) {
  return {
    network: row.network,
    payer: row.payer,
    nonce: row.nonce,
    payTo: row.payTo,
    valueAtomic: row.valueAtomic,
    validAfter: row.validAfter,
    validBefore: row.validBefore,
  };
}

export function sellerPlanSweepStatus(result: SellerPlanSweepResult): number {
  return result.rowErrors > 0 ? 500 : 200;
}

export async function sweepSellerPlanOpenRows(deps: SellerPlanSweepDeps): Promise<SellerPlanSweepResult> {
  const now = deps.now ?? Date.now;
  const maxRows = deps.maxRows ?? SELLER_PLAN_SWEEP_MAX_ROWS;
  const budgetMs = deps.budgetMs ?? SELLER_PLAN_SWEEP_BUDGET_MS;
  const started = now();
  const left = () => budgetMs - (now() - started);
  const result: SellerPlanSweepResult = { examined: 0, settled: 0, failed: 0, granted: 0, skippedBudget: 0, rowErrors: 0 };
  const grant = async (row: SellerAuthRow) => {
    const g = await deps.store.grantIfNeeded(row, new Date(now()).toISOString(), SELLER_PLAN_PERIOD_DAYS);
    if (g?.extended) result.granted++;
    else if (!g) result.rowErrors++;
  };

  const unfulfilled = await deps.store.settledUnfulfilled(maxRows);
  for (let i = 0; i < unfulfilled.length; i++) {
    if (left() <= 0) {
      result.skippedBudget += unfulfilled.length - i;
      return result;
    }
    result.examined++;
    try {
      await grant(unfulfilled[i]!);
    } catch (error) {
      result.rowErrors++;
      logServerErrorSafe("cron.seller_plan_open_rows.grant", error);
    }
  }

  const room = maxRows - result.examined;
  if (room <= 0) return result;
  const rows = await deps.store.rowsToResolve(SELLER_PLAN_SWEEP_MIN_AGE_SEC, room);
  for (let i = 0; i < rows.length; i++) {
    if (left() <= 0) {
      result.skippedBudget += rows.length - i;
      break;
    }
    result.examined++;
    const row = rows[i]!;
    try {
      const resolved = await deps.resolver.resolve(chainAuth(row));
      if (resolved.kind === "settled") {
        const own = await deps.isOwnWallet(getAddress(row.payer));
        await deps.store.resolveSettled(row, resolved.tx.toLowerCase(), own);
        result.settled++;
        await grant(row);
      } else if (resolved.kind === "failed") {
        if (await deps.store.markFailed(row, resolved.reason)) result.failed++;
      }
    } catch (error) {
      result.rowErrors++;
      logServerErrorSafe("cron.seller_plan_open_rows.row", error);
    }
  }
  return result;
}
