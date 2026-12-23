// ============================================================
// PAID_CHECK_OPEN_SWEEP_MAX_ROWS、PaidCheckOpenSweepResult、sweepPaidCheckOpenRows、resolverByNetwork、ledgerForOpenRow を export する。
// 入口: PAID_CHECK_OPEN_SWEEP_MAX_ROWS、PaidCheckOpenSweepResult、sweepPaidCheckOpenRows。
// ============================================================
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { X402_NETWORK as USDG_NETWORK } from "../../../packages/rwa/x402";
import { createPaidCheckChainResolver } from "./chain-resolver";
import { isOwnOveragePayer } from "./ledger";
import { ledgerRouteOf } from "./route-store";
import { createUsdgChainResolver } from "./usdg-chain-resolver";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** 1 回の cron が読む paid_check の行の上限。Pro の sweep には混ぜない。 */
export const PAID_CHECK_OPEN_SWEEP_MAX_ROWS = 8;

export type PaidCheckOpenSweepResult = {
  examined: number;
  settled: number;
  failed: number;
  rowErrors: number;
};

/** 行の network のチェーンで読む。USDG の行を Base で読むと、払われた行を「未使用で期限切れ」と間違える。 */
export function resolverByNetwork(
  base: ChainResolver = createPaidCheckChainResolver(),
  usdg: ChainResolver = createUsdgChainResolver(),
): ChainResolver {
  return { resolve: (a) => (a.network === USDG_NETWORK ? usdg : base).resolve(a) };
}

export async function ledgerForOpenRow(row: PaymentRow): Promise<LedgerEntry> {
  const isOwn = await isOwnOveragePayer({ network: row.network, payer: row.payer });
  return { rail: "x402", payer: row.payer, route: ledgerRouteOf(row.bindingValue), isOwnWallet: isOwn };
}

/**
 * paid_check の開いた行（received・pending・released・期限の切れた settling）を 1 回ずつ読む。
 * settled なら台帳に残して終わり。Pro の付与はしない。
 */
export async function sweepPaidCheckOpenRows(deps: {
  store: PaymentStore;
  resolver: ChainResolver;
  ledgerFor: (row: PaymentRow) => Promise<LedgerEntry>;
  maxRows?: number;
}): Promise<PaidCheckOpenSweepResult> {
  const rows = await deps.store.listPaidCheckRowsToResolve(deps.maxRows ?? PAID_CHECK_OPEN_SWEEP_MAX_ROWS);
  const result: PaidCheckOpenSweepResult = { examined: rows.length, settled: 0, failed: 0, rowErrors: 0 };
  for (const row of rows) {
    if (row.product !== "paid_check") continue;
    try {
      const resolution = await deps.resolver.resolve(row);
      const wrote = await applyResolution(deps.store, row, resolution, await deps.ledgerFor(row));
      if (!wrote) continue;
      if (resolution.kind === "settled") result.settled++;
      else if (resolution.kind === "failed") result.failed++;
    } catch (error) {
      result.rowErrors++;
      logServerErrorSafe("cron.paid_check_open_rows.row", error);
    }
  }
  return result;
}
