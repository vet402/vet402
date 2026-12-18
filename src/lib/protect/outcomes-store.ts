import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isUniqueViolationError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import type { OrderOutcomeReport } from "@/lib/protect/outcome-report";
import { bodyForOutcomeSignature } from "@/lib/protect/outcome-report";

export type OutcomeInsertResult =
  | { ok: true; replay: boolean }
  | { ok: false; conflict: true }
  | { ok: false; unavailable: true };

export async function insertProtectOutcome(report: OrderOutcomeReport): Promise<OutcomeInsertResult> {
  const db = getDb();
  if (!db) return { ok: false, unavailable: true };
  const body_jcs = bodyForOutcomeSignature(report);
  try {
    await db.execute(sql`
      INSERT INTO protect_outcomes (
        type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
        amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
      ) VALUES (
        ${report.type},
        ${report.idempotencyKey},
        ${report.paymentInfoHash},
        ${report.itemIndex},
        ${report.batchId},
        ${report.lane},
        ${report.chain},
        ${report.token},
        ${report.receiver},
        ${report.origin},
        ${report.amount},
        ${report.verdict},
        ${JSON.stringify(report.reasonCodes)}::jsonb,
        ${report.captureTxHash},
        ${report.voidTxHash},
        ${report.decidedAt}::timestamptz,
        ${report.affiliated},
        ${report.keyId},
        ${report.signature},
        ${body_jcs}
      )
    `);
    return { ok: true, replay: false };
  } catch (error) {
    if (!isUniqueViolationError(error)) throw error;
    const existing = await db.execute(sql`
      SELECT body_jcs FROM protect_outcomes WHERE idempotency_key = ${report.idempotencyKey} LIMIT 1
    `);
    const row = rowsOf<{ body_jcs?: string }>(existing)[0];
    const prev = row?.body_jcs;
    if (prev === body_jcs) return { ok: true, replay: true };
    return { ok: false, conflict: true };
  }
}