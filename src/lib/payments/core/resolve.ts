// ============================================================
// ChainResolution、ChainAuthorization、ChainResolver、applyResolution、resolveOpenRows を export する。
// 入口: ChainResolution、ChainAuthorization、ChainResolver、applyResolution、resolveOpenRows。
// ============================================================
import type { AuthorizationKey } from "./identity";
import type { FailureReason } from "./machine";
import type { LedgerEntry, PaymentRow, PaymentStore } from "./store";

/**
 * D1 K5（2026-12-10）: チェーンの真実で 1 つの認可を決める口。
 *   settled  AuthorizationUsed の対の Transfer が payTo へ価格で動いた（tx）
 *   failed   お金は動かず、もう動かない（期限切れで未使用・取り消し・ほかへの使用）
 *   open     まだ使われていない（validBefore の前）
 *   pending  読めなかった・決められない（推測で決めない）
 *
 * Pro の cron（pro-open-sweep）と、paid_check の route・paid_check の cron がこの口を使う。
 * null のときは初見の判定もしない（main と同じ答え）。golden は解決役を渡さない。
 */
export type ChainResolution =
  | { kind: "settled"; tx: string }
  | { kind: "failed"; reason: FailureReason }
  | { kind: "open" }
  | { kind: "pending"; reason: string };

export type ChainAuthorization = AuthorizationKey & { payTo: string; valueAtomic: string; validAfter: number; validBefore: number };

export interface ChainResolver {
  resolve(a: ChainAuthorization): Promise<ChainResolution>;
}

/** 開いた行 1 つにチェーンの答えを当てる（sweep と再送が使う）。書いたら true。 */
export async function applyResolution(
  store: PaymentStore,
  row: PaymentRow,
  resolution: ChainResolution,
  ledger: LedgerEntry,
): Promise<boolean> {
  const k: AuthorizationKey = { network: row.network, payer: row.payer, nonce: row.nonce };
  if (resolution.kind === "settled") return store.resolveSettled(k, { tx: resolution.tx, ledger });
  if (resolution.kind === "failed") return store.resolveFailed(k, resolution.reason);
  return false;
}

/** 開いた行を 1 回ずつ解決する。Pro の cron は pro-open-sweep が applyResolution を使う。これは試験が使う。 */
export async function resolveOpenRows(
  store: PaymentStore,
  rows: PaymentRow[],
  resolver: ChainResolver,
  ledgerFor: (row: PaymentRow) => LedgerEntry,
): Promise<{ examined: number; settled: number; failed: number }> {
  let settled = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.state === "settled" || row.state === "failed" || row.leaseActive) continue;
    const r = await resolver.resolve(row);
    if (await applyResolution(store, row, r, ledgerFor(row))) {
      if (r.kind === "settled") settled++;
      if (r.kind === "failed") failed++;
    }
  }
  return { examined: rows.length, settled, failed };
}
