// ============================================================
// insertPayerReconcileRun、listPayerReconcileRuns を export する。
// 入口: insertPayerReconcileRun、listPayerReconcileRuns。
// ============================================================
import { desc, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { payerReconcileRuns } from "@/lib/db/schema";
import { toCaip2 } from "@/lib/observatory/chains";
import { openUnrecordedKey } from "./payer-reconcile-network";
import { rowsOf } from "./upsert";
import type { PayerReconcileResult } from "./payer-reconcile";

export type HistoricalUnrecordedTx = {
  network: string;
  payer: string;
  tx: string;
  windowFrom: string;
  windowTo: string;
  firstSeenAt: string;
};

export async function insertPayerReconcileRun(result: PayerReconcileResult): Promise<void> {
  const db = getDb();
  if (!db) throw new Error("insertPayerReconcileRun: DATABASE_URL is not configured");
  await db.insert(payerReconcileRuns).values({
    ranAt: new Date(result.at),
    ok: result.ok,
    totalUnrecorded: result.totalUnrecorded,
    totalPending: 0,
    windowFrom: new Date(result.windowFrom),
    windowTo: new Date(result.windowTo),
    chainsJson: result.chains,
  });
}

export async function listPayerReconcileRuns(limit = 30): Promise<
  {
    id: number;
    ranAt: string;
    ok: boolean;
    totalUnrecorded: number;
    totalPending: number;
    windowFrom: string;
    windowTo: string;
    chains: PayerReconcileResult["chains"];
  }[]
> {
  const db = getDb();
  if (!db) throw new Error("listPayerReconcileRuns: DATABASE_URL is not configured");
  const rows = await db
    .select()
    .from(payerReconcileRuns)
    .orderBy(desc(payerReconcileRuns.ranAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    ranAt: r.ranAt.toISOString(),
    ok: r.ok,
    totalUnrecorded: r.totalUnrecorded,
    totalPending: r.totalPending,
    windowFrom: r.windowFrom.toISOString(),
    windowTo: r.windowTo.toISOString(),
    chains: r.chainsJson as PayerReconcileResult["chains"],
  }));
}

function dedupeHistoricalUnrecorded(rows: HistoricalUnrecordedTx[]): HistoricalUnrecordedTx[] {
  const map = new Map<string, HistoricalUnrecordedTx>();
  for (const row of rows) {
    const caip = toCaip2(row.network) ?? row.network;
    const key = openUnrecordedKey(caip, row.payer, row.tx);
    const item: HistoricalUnrecordedTx = { ...row, network: caip };
    const existing = map.get(key);
    if (!existing || item.firstSeenAt < existing.firstSeenAt) map.set(key, item);
  }
  return [...map.values()].sort(
    (a, b) =>
      a.network.localeCompare(b.network) ||
      a.payer.localeCompare(b.payer) ||
      a.tx.localeCompare(b.tx),
  );
}

/** 過去の全部の回から、未記録 tx を (network, payer, tx) で重複なし。最初に載った回の ranAt と窓。 */
export async function listHistoricalUnrecordedTxsFromRuns(): Promise<HistoricalUnrecordedTx[]> {
  const db = getDb();
  if (!db) throw new Error("listHistoricalUnrecordedTxsFromRuns: DATABASE_URL is not configured");
  const rows = rowsOf<{
    network: string;
    payer: string;
    tx: string;
    window_from: string | Date;
    window_to: string | Date;
    first_seen_at: string | Date;
  }>(
    await db.execute(sql`
      SELECT DISTINCT ON (
        c->>'network',
        c->>'payer',
        tx_elem
      )
        c->>'network' AS network,
        c->>'payer' AS payer,
        tx_elem AS tx,
        c->>'windowFrom' AS window_from,
        c->>'windowTo' AS window_to,
        r.ran_at AS first_seen_at
      FROM payer_reconcile_runs r
      CROSS JOIN LATERAL jsonb_array_elements(r.chains_json) AS c
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(c->'unrecordedTxs') = 'array' THEN c->'unrecordedTxs' ELSE '[]'::jsonb END
      ) AS tx_elem
      WHERE c->>'status' IN ('ok', 'unavailable')
        AND tx_elem IS NOT NULL
        AND trim(tx_elem) <> ''
      ORDER BY
        c->>'network',
        c->>'payer',
        tx_elem,
        r.ran_at ASC
    `),
  );
  const mapped = rows.map((row) => {
    const caip = toCaip2(row.network) ?? row.network;
    return {
      network: caip,
      payer: row.payer,
      tx: row.tx,
      windowFrom: new Date(row.window_from).toISOString(),
      windowTo: new Date(row.window_to).toISOString(),
      firstSeenAt: new Date(row.first_seen_at).toISOString(),
    };
  });
  return dedupeHistoricalUnrecorded(mapped);
}