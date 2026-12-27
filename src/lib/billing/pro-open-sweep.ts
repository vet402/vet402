// ============================================================
// PRO_OPEN_SWEEP_MAX_ROWS、PRO_OPEN_SWEEP_BUDGET_MS、PRO_OPEN_NOT_HISTORICAL、ProOpenSweepResult、ProOpenSweepDeps、proOpenCronResponse、sweepProOpenRows を export する。
// 入口: PRO_OPEN_SWEEP_MAX_ROWS、PRO_OPEN_SWEEP_BUDGET_MS、PRO_OPEN_NOT_HISTORICAL、ProOpenSweepResult、ProOpenSweepDeps、proOpenCronResponse、sweepProOpenRows。
// ============================================================
import type { ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { confirmProOpenRow } from "./pro-open-confirm";
import { PRO_USDC_PERIOD_DAYS } from "./pro-usdc-plan";
import { proOpenSweepRowOffset } from "./subscription-guard";

/** 1 回の cron が触る行の上限（付与とチェーン読みの合計）。 */
export const PRO_OPEN_SWEEP_MAX_ROWS = 8;
/** 1回に一覧から読む候補の上限。確かめるのは MAX_ROWS まで。 */
export const PRO_OPEN_SWEEP_MAX_CANDIDATES = 1000;
/**
 * 新しい行を始めない時刻。1 行のチェーン読みは最大 15 秒なので、
 * route の maxDuration 60 秒に対して 40 秒で打ち切る。
 */
export const PRO_OPEN_SWEEP_BUDGET_MS = 40_000;

/** 本番の RPC が過去ブロックに最新状態を返すとき、confirm が残す理由。 */
export const PRO_OPEN_NOT_HISTORICAL = "authorization_state_not_historical";

export type ProOpenSweepResult = {
  examined: number;
  settled: number;
  failed: number;
  granted: number;
  skippedBudget: number;
  rowErrors: number;
  historicalUnresolved: number;
};

export type ProOpenSweepDeps = {
  store: PaymentStore;
  resolver: ChainResolver;
  ledgerFor: (row: PaymentRow) => Promise<LedgerEntry>;
  now?: () => number;
  maxRows?: number;
  budgetMs?: number;
  periodDays?: number;
};

/**
 * 監視は非 200 のときだけ ALERTS に書く（verify-settlements と同じ）。
 * 過去ブロックの状態が履歴でない行は、次回も同じ答えになるので 500 のまま残す。
 * 1 行の失敗も 500。一時的に読めなかった行は pending のまま、200 で次回へ回す。
 */
export function proOpenCronResponse(summary: ProOpenSweepResult): { status: number; body: Record<string, unknown> } {
  if (summary.historicalUnresolved > 0) {
    return { status: 500, body: { ok: false, error: PRO_OPEN_NOT_HISTORICAL, ...summary } };
  }
  if (summary.rowErrors > 0) {
    return { status: 500, body: { ok: false, error: "row_errors", ...summary } };
  }
  return { status: 200, body: { ok: true, ...summary } };
}

/** 未付与の settled を先に付与し、残りで開いた行と released を 1 回ずつ読む。 */
export async function sweepProOpenRows(deps: ProOpenSweepDeps): Promise<ProOpenSweepResult> {
  const now = deps.now ?? Date.now;
  const maxRows = deps.maxRows ?? PRO_OPEN_SWEEP_MAX_ROWS;
  const budgetMs = deps.budgetMs ?? PRO_OPEN_SWEEP_BUDGET_MS;
  const periodDays = deps.periodDays ?? PRO_USDC_PERIOD_DAYS;
  const started = now();
  const left = () => budgetMs - (now() - started);
  const result: ProOpenSweepResult = {
    examined: 0,
    settled: 0,
    failed: 0,
    granted: 0,
    skippedBudget: 0,
    rowErrors: 0,
    historicalUnresolved: 0,
  };

  const grants = await deps.store.listSettledUnfulfilledPro(maxRows);
  for (let i = 0; i < grants.length && result.examined < maxRows; i++) {
    if (left() <= 0) {
      result.skippedBudget += grants.length - i;
      break;
    }
    result.examined++;
    const row = grants[i]!;
    try {
      const granted = await deps.store.fulfillProGrant(row, new Date(now()).toISOString(), periodDays);
      if (granted?.extended) result.granted++;
      else if (!granted) result.rowErrors++;
    } catch (error) {
      result.rowErrors++;
      logServerErrorSafe("cron.pro_open_rows.grant", error);
    }
  }

  const room = maxRows - result.examined;
  if (room <= 0 || left() <= 0) return result;

  // 解けない行が先頭に居続けても後ろに届くよう、候補を輪として room 件ずつ進む。
  const allRows = await deps.store.listProRowsToResolve(PRO_OPEN_SWEEP_MAX_CANDIDATES);
  if (allRows.length === PRO_OPEN_SWEEP_MAX_CANDIDATES) {
    logServerErrorSafe("billing_pro_open_rows_over_cap", new Error(`at least ${allRows.length} open rows; later ones are not read`));
  }
  const offset = allRows.length > room ? proOpenSweepRowOffset(started, allRows.length, room) : 0;
  const rows = [...allRows.slice(offset), ...allRows.slice(0, offset)].slice(0, room);
  for (let i = 0; i < rows.length; i++) {
    if (left() <= 0) {
      result.skippedBudget += rows.length - i;
      break;
    }
    result.examined++;
    const row = rows[i]!;
    try {
      const outcome = await confirmProOpenRow({
        store: deps.store,
        resolver: deps.resolver,
        row,
        ledger: await deps.ledgerFor(row),
        nowIso: new Date(now()).toISOString(),
        periodDays,
      });
      if (outcome.kind === "unread" && outcome.reason === PRO_OPEN_NOT_HISTORICAL) {
        result.historicalUnresolved++;
        continue;
      }
      if (outcome.kind === "settled") {
        result.settled++;
        if (outcome.grant?.extended) result.granted++;
        else if (!outcome.grant) result.rowErrors++;
      } else if (outcome.kind === "failed") {
        result.failed++;
      }
    } catch (error) {
      result.rowErrors++;
      logServerErrorSafe("cron.pro_open_rows.row", error);
    }
  }
  return result;
}
