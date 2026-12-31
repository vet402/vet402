import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import type { ProtectOutcomeRow, PayerResolution } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

function mapRow(r: Record<string, unknown>): ProtectOutcomeRow & { id: string } {
  return {
    id: String(r.id),
    idempotencyKey: String(r.idempotency_key ?? ""),
    paymentInfoHash: String(r.payment_info_hash),
    itemIndex: r.item_index === null || r.item_index === undefined ? null : Number(r.item_index),
    lane: String(r.lane),
    amount: String(r.amount),
    verdict: String(r.verdict) as "pass" | "fail",
    reasonCodes: Array.isArray(r.reason_codes) ? (r.reason_codes as string[]) : [],
    captureTxHash: r.capture_tx_hash ? String(r.capture_tx_hash) : null,
    voidTxHash: r.void_tx_hash ? String(r.void_tx_hash) : null,
    decidedAt: new Date(String(r.decided_at)).toISOString(),
    affiliated: Boolean(r.affiliated),
    origin: String(r.origin),
    receiver: String(r.receiver),
    chain: String(r.chain),
  };
}

export type OutcomesByHostResult =
  | { ok: true; rows: ProtectOutcomeRow[]; payerByUnitKey: Map<string, PayerResolution> }
  | { ok: false; unavailable: true };

export async function loadProtectOutcomesForHost(host: string): Promise<OutcomesByHostResult> {
  const db = getDb();
  if (!db) return { ok: false, unavailable: true };
  const h = host.toLowerCase();
  try {
    const raw = await db.execute(sql`
      SELECT id, idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
             capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
      FROM protect_outcomes
      WHERE decided_at > now() - interval '40 days'
        AND (
          lower(origin) = ${h}
          OR lower(origin) = ${`https://${h}`}
          OR lower(origin) = ${`http://${h}`}
        )
      ORDER BY decided_at DESC, id DESC
      LIMIT 2000
    `);
    const mapped = rowsOf<Record<string, unknown>>(raw).map(mapRow);
    const rows: ProtectOutcomeRow[] = mapped.map(({ id: _id, ...r }) => r);
    const payerByUnitKey = new Map<string, PayerResolution>();
    const ids = mapped.map((r) => r.id);
    if (ids.length > 0) {
      const payRows = await db.execute(sql`
        SELECT outcome_id::text AS outcome_id, payer_key, resolution
        FROM protect_outcome_payers_internal
        WHERE outcome_id = ANY(ARRAY[${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}])
      `);
      const payByOutcome = new Map<string, Record<string, unknown>>();
      for (const p of rowsOf<Record<string, unknown>>(payRows)) {
        payByOutcome.set(String(p.outcome_id), p);
      }
      for (const row of mapped) {
        const p = payByOutcome.get(row.id);
        if (!p) continue;
        const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
        const unresolved = String(p.resolution) === "unresolved" || String(p.payer_key) === "unresolved";
        let amountAtomic = 0n;
        try {
          amountAtomic = BigInt(row.amount);
        } catch {
          amountAtomic = 0n;
        }
        payerByUnitKey.set(unitKey, {
          payerKey: unresolved ? null : String(p.payer_key),
          unresolved,
          amountAtomic,
        });
      }
    }
    return { ok: true, rows, payerByUnitKey };
  } catch (error) {
    if (isMissingSchemaError(error)) return { ok: false, unavailable: true };
    throw error;
  }
}