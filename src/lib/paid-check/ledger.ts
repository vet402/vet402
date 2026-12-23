// ============================================================
// claimMppSignature、isMppSignatureUsed、releaseMppSignature、OverageRecord、isOwnOveragePayer、recordOveragePayment を export する。
// 入口: claimMppSignature、isMppSignatureUsed、releaseMppSignature、OverageRecord、isOwnOveragePayer、recordOveragePayment。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { loadOwnWalletContext, type OwnWalletContext } from "@/lib/settlements/own-wallets";
import { PAID_CHECK_ROUTE } from "./config";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export async function claimMppSignature(signature: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const rows = rowsOf<{ signature: string }>(
    await db.execute(sql`
      INSERT INTO mpp_used_signatures (signature)
      VALUES (${signature})
      ON CONFLICT DO NOTHING
      RETURNING signature
    `),
  );
  return rows.length === 1;
}

/** Read-only: has this signature already bought an answer? (No write, no claim.) */
export async function isMppSignatureUsed(signature: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const rows = rowsOf<{ signature: string }>(
    await db.execute(sql`SELECT signature FROM mpp_used_signatures WHERE signature = ${signature} LIMIT 1`),
  );
  return rows.length === 1;
}

export async function releaseMppSignature(signature: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.execute(sql`DELETE FROM mpp_used_signatures WHERE signature = ${signature}`);
}

/** 答えを返せず、返金の対象として残した取引か（mpp_unused_prepaid）。 */
export async function isMppUnusedPrepaid(signature: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const rows = rowsOf<{ signature: string }>(
    await db.execute(sql`SELECT signature FROM mpp_unused_prepaid WHERE signature = ${signature} LIMIT 1`),
  );
  return rows.length === 1;
}

export type MppUnusedPrepaid = {
  signature: string;
  network: string;
  payer: string | null;
  recipient: string;
  amountAtomic: string;
  route: string;
  /** http_<status>・too_slow・no_verdict・error */
  reason: string;
};

/**
 * 2026-12-14（特命A 案1）: 判定を返せなかった MPP の先払いを 1 行残す。書けたら true。
 * 表が無い・DB が無い・書けないときは false（呼ぶ側は署名を使い済みにせず元に戻す）。売上の台帳（x402_overage_payments）には書かない。
 */
export async function recordMppUnusedPrepaid(row: MppUnusedPrepaid): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    await db.execute(sql`
      INSERT INTO mpp_unused_prepaid (signature, network, payer, recipient, amount_atomic, route, reason)
      VALUES (${row.signature}, ${row.network}, ${row.payer}, ${row.recipient}, ${row.amountAtomic}, ${row.route}, ${row.reason})
      ON CONFLICT (signature) DO NOTHING
    `);
    return true;
  } catch (err) {
    logServerErrorSafe("mpp_unused_prepaid_insert", err);
    return false;
  }
}

export type OverageRecord = {
  network: string;
  rail: "x402" | "mpp";
  payer: string | null;
  amountAtomic: string;
  tx: string;
};

/** is_own_wallet of x402_overage_payments: the payer is one of vet402's own wallets on that network. */
export async function isOwnOveragePayer(
  record: Pick<OverageRecord, "network" | "payer">,
  ownCtx?: OwnWalletContext | null,
): Promise<boolean> {
  if (!record.payer) return false;
  try {
    const ctx = ownCtx === undefined ? await loadOwnWalletContext() : ownCtx;
    if (!ctx) return false;
    const set = ctx.byNetwork.get(record.network);
    const norm =
      record.network.startsWith("eip155:") || record.network.startsWith("xrpl:")
        ? record.payer.toLowerCase()
        : record.payer;
    return !!set?.has(norm);
  } catch (err) {
    logServerErrorSafe("paid_check_own_wallet", err);
    return false;
  }
}

/**
 * 2026-12-11 D1 B1: 対象なしの ON CONFLICT DO NOTHING。scripts/sql/2026-12-11-ledger-payment-key.sql の前（tx の一意）でも
 * 後（payment_key が NULL の行どうしの tx の部分一意）でも同じに効く。`ON CONFLICT (tx)` は SQL の後に 42P10 で落ちる。
 */
export async function recordOveragePayment(
  record: OverageRecord,
  ownCtx?: OwnWalletContext | null,
  route: string = PAID_CHECK_ROUTE,
): Promise<void> {
  const db = getDb();
  if (!db) return;
  const isOwn = await isOwnOveragePayer(record, ownCtx);
  try {
    await db.execute(sql`
      INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
      VALUES (${record.network}, ${record.rail}, ${record.payer}, ${record.amountAtomic}, ${record.tx}, ${route}, ${isOwn})
      ON CONFLICT DO NOTHING
    `);
  } catch (err) {
    logServerErrorSafe("paid_check_overage_insert", err);
  }
}