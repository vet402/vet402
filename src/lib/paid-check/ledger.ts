// ============================================================
// claimMppSignature、isMppSignatureUsed、isMppUnusedPrepaid、takeMppUnusedPrepaid、keepMppUnusedPrepaid、OverageRecord、isOwnOveragePayer、recordOveragePayment を export する。
// 入口: claimMppSignature、isMppSignatureUsed、isMppUnusedPrepaid、takeMppUnusedPrepaid、keepMppUnusedPrepaid、OverageRecord、isOwnOveragePayer、recordOveragePayment。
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
 * 判定を返せなかった MPP の先払いを、返金の対象として 1 行残す（2026-12-14 特命A 案1）。売上の台帳には書かない。
 * 署名の使い済みと行を 1 文で書く。2 文に分けると、その間に来た別の要求が答えを受け取り、答えと返金の両方が出る。
 * 返すのは、この取引に返金前の行があるか（false = もう答えに使われたか、返金した）。書けなければ投げ、何も残さない。
 */
export async function keepMppUnusedPrepaid(row: MppUnusedPrepaid): Promise<boolean> {
  const db = getDb();
  if (!db) throw new Error("mpp_unused_prepaid_no_db");
  const rows = rowsOf<{ refundable: boolean }>(
    await db.execute(sql`
      WITH claimed AS (
        INSERT INTO mpp_used_signatures (signature) VALUES (${row.signature})
        ON CONFLICT DO NOTHING RETURNING signature
      ), kept AS (
        INSERT INTO mpp_unused_prepaid (signature, network, payer, recipient, amount_atomic, route, reason)
        SELECT signature, ${row.network}::text, ${row.payer}::text, ${row.recipient}::text, ${row.amountAtomic}::text, ${row.route}::text, ${row.reason}::text
        FROM claimed
        ON CONFLICT (signature) DO NOTHING RETURNING signature
      )
      SELECT EXISTS (SELECT 1 FROM kept)
        OR EXISTS (SELECT 1 FROM mpp_unused_prepaid WHERE signature = ${row.signature} AND refunded_at IS NULL) AS refundable
    `),
  );
  return rows[0]?.refundable === true;
}

/**
 * 返金前の行を消して、その支払いを答えに使う。true は消せた 1 つの要求だけ。
 * 返金する人は、送金の前に refunded_at を埋める（docs/INCIDENT_RUNBOOK.md §12）。同じ行を取り合うので、
 * 埋まった後はここで消せず、消えた後は埋める行が無い。答えと返金の両方は出ない。
 */
export async function takeMppUnusedPrepaid(signature: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const rows = rowsOf<{ signature: string }>(
    await db.execute(sql`
      DELETE FROM mpp_unused_prepaid
      WHERE signature = ${signature} AND refunded_at IS NULL AND refund_tx IS NULL
      RETURNING signature
    `),
  );
  return rows.length === 1;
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
export async function overageLedgerHasTx(tx: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    return rowsOf(await db.execute(sql`SELECT 1 FROM x402_overage_payments WHERE tx = ${tx} LIMIT 1`)).length > 0;
  } catch (err) {
    logServerErrorSafe("paid_check_overage_has_tx", err);
    return false;
  }
}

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