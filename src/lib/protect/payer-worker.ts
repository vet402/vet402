import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { buildBatchIndex, resolvePayerForRow, type ProtectRpc } from "@/lib/protect/payer-resolve";
import { payerHashConfigured } from "@/lib/protect/payer-hash";
import { logServerInfoSafe } from "@/lib/util/log-safe";
export type PayerWorkerDeps = {
  rpc?: ProtectRpc;
  latestBlock?: bigint;
  buyerPools?: ReadonlySet<string>;
};

function mapRow(r: Record<string, unknown>): ProtectOutcomeRow {
  return {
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

export async function runProtectPayerResolveBatch(deps: PayerWorkerDeps = {}): Promise<{
  scanned: number;
  resolved: number;
  skipped: boolean;
}> {
  const db = getDb();
  if (!db) return { scanned: 0, resolved: 0, skipped: true };
  if (!payerHashConfigured()) {
    logServerInfoSafe("protect.payer-worker", { skipped: true, reason: "payer_hash_secret_unconfigured" });
    return { scanned: 0, resolved: 0, skipped: true };
  }
  const rpc = deps.rpc;
  if (!rpc) {
    logServerInfoSafe("protect.payer-worker", { skipped: true, reason: "rpc_unconfigured" });
    return { scanned: 0, resolved: 0, skipped: true };
  }
  try {
    const raw = await db.execute(sql`
      SELECT po.id, po.payment_info_hash, po.item_index, po.lane, po.amount, po.verdict, po.reason_codes,
             po.capture_tx_hash, po.void_tx_hash, po.decided_at, po.affiliated, po.origin, po.receiver, po.chain
      FROM protect_outcomes po
      LEFT JOIN protect_outcome_payers_internal p ON p.outcome_id = po.id
      WHERE p.outcome_id IS NULL
        AND po.ingested_at > now() - interval '72 hours'
      ORDER BY po.ingested_at ASC
      LIMIT 50
    `);
    const pending = rowsOf<Record<string, unknown>>(raw);
    if (pending.length === 0) return { scanned: 0, resolved: 0, skipped: false };
    const rows = pending.map(mapRow);
    const batch = buildBatchIndex(rows);
    const pools = deps.buyerPools ?? new Set<string>();
    const latest = deps.latestBlock ?? 0n;
    let resolved = 0;
    for (let i = 0; i < pending.length; i++) {
      const row = rows[i]!;
      const id = String(pending[i]!.id);
      const result = await resolvePayerForRow(row, batch, rpc, row.chain, pools, latest);
      await db.execute(sql`
        INSERT INTO protect_outcome_payers_internal (outcome_id, payer_key, resolution, resolved_at)
        VALUES (
          ${id}::uuid,
          ${result.payerKey ?? "unresolved"},
          ${result.resolution},
          ${result.payerKey ? sql`now()` : null}
        )
        ON CONFLICT (outcome_id) DO NOTHING
      `);
      if (result.payerKey) resolved += 1;
    }
    return { scanned: pending.length, resolved, skipped: false };
  } catch (error) {
    if (isMissingSchemaError(error)) return { scanned: 0, resolved: 0, skipped: true };
    throw error;
  }
}