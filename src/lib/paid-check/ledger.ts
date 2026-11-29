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

export type OverageRecord = {
  network: string;
  rail: "x402" | "mpp";
  payer: string | null;
  amountAtomic: string;
  tx: string;
};

export async function recordOveragePayment(
  record: OverageRecord,
  ownCtx?: OwnWalletContext | null,
  route: string = PAID_CHECK_ROUTE,
): Promise<void> {
  const db = getDb();
  if (!db) return;
  let isOwn = false;
  if (record.payer) {
    try {
      const ctx = ownCtx === undefined ? await loadOwnWalletContext() : ownCtx;
      if (ctx) {
        const set = ctx.byNetwork.get(record.network);
        const norm =
          record.network.startsWith("eip155:") || record.network.startsWith("xrpl:")
            ? record.payer.toLowerCase()
            : record.payer;
        isOwn = !!set?.has(norm);
      }
    } catch (err) {
      logServerErrorSafe("paid_check_own_wallet", err);
    }
  }
  try {
    await db.execute(sql`
      INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
      VALUES (${record.network}, ${record.rail}, ${record.payer}, ${record.amountAtomic}, ${record.tx}, ${route}, ${isOwn})
      ON CONFLICT (tx) DO NOTHING
    `);
  } catch (err) {
    logServerErrorSafe("paid_check_overage_insert", err);
  }
}