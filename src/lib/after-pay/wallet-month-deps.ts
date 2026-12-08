// 本番の読み手（財布の月の一覧と 1 件の返金の根拠）。読むだけ。書かない。
//   settlements: 盲検中の財布の行は settlementPayerPublic で外す（/resolve と同じ規則）。
//   settlement_daily: 畳まれた日の件数（tx なし）。表が無ければ null。
//   x402_l1_purchases: vet402 自身の購入を tx で引く。公開してよい行（publicPurchaseVisible）の settled だけ。
//   掲載の記録: after-pay と同じ delivery 欄のスナップショット（pickDeliveryRow）。
// 生の応答・支払いのペイロード・402 の本文の列は読まない。DB が無ければ null（route は 503）。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { bazaarDeliveryFieldFromFeedRow } from "@/lib/delivery/bazaar-field";
import { getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
import { publicPurchaseVisible, settlementPayerPublic } from "@/lib/observatory/blind";
import { DAILY_RETENTION_DAYS, RAW_RETENTION_DAYS } from "@/lib/settlements/rollup";
import { rowsOf } from "@/lib/settlements/upsert";
import { pickDeliveryRow, productionAfterPayDeps } from "./deps";
import type { OwnPurchase, RefundBasisDeps, WalletMonthDeps, WalletSettlementRow } from "./wallet-month";

type Db = NonNullable<ReturnType<typeof getDb>>;

const AT = sql`coalesce(s.block_time, s.observed_at)`;

export function walletMonthReaders(db: Db): Pick<WalletMonthDeps, "settlements" | "countsOnly" | "ownPurchases"> {
  return {
    settlements: async (q) => {
      const ids = JSON.stringify(q.payerIds);
      const where = sql`s.payer_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb))
          AND ${AT} >= ${q.from.toISOString()}::timestamptz AND ${AT} < ${q.to.toISOString()}::timestamptz
          AND ${sql.raw(settlementPayerPublic("s.payer_id"))}`;
      const [rows, total] = await Promise.all([
        timedDbExecute(() =>
          db.execute(sql`
            SELECT s.purchase_id, s.chain, s.tx_hash, s.payee, s.payee_id, s.asset, s.amount,
                   to_char(${AT} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
                   s.attribution, s.source,
                   coalesce(e.canonical_url, e.resource_url) AS url, e.method
            FROM settlements s
            LEFT JOIN x402_endpoints e ON e.id = s.endpoint_id
            WHERE ${where}
            ORDER BY ${AT} DESC, s.purchase_id
            LIMIT ${q.max + 1}`),
        ),
        timedDbExecute(() => db.execute(sql`SELECT count(*)::int AS n FROM settlements s WHERE ${where}`)),
      ]);
      return { rows: rowsOf<WalletSettlementRow>(rows), total: rowsOf<{ n: number }>(total)[0]?.n ?? 0 };
    },
    countsOnly: async (q) => {
      try {
        const r = rowsOf<{ n: number; days: number }>(
          await timedDbExecute(() =>
            db.execute(sql`
              SELECT coalesce(sum(n), 0)::int AS n, count(DISTINCT day)::int AS days
              FROM settlement_daily
              WHERE payer_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(q.payerIds)}::jsonb))
                AND day >= ${q.from.toISOString().slice(0, 10)}::date AND day < ${q.to.toISOString().slice(0, 10)}::date
                AND ${sql.raw(settlementPayerPublic("payer_id"))}`),
          ),
        )[0];
        return { payments: r?.n ?? 0, days: r?.days ?? 0 };
      } catch (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
    },
    ownPurchases: async (txs) => {
      if (txs.length === 0) return [];
      const lowered = JSON.stringify([...new Set(txs.map((t) => t.tx.toLowerCase()))]);
      return rowsOf<OwnPurchase>(
        await timedDbExecute(() =>
          db.execute(sql`
            SELECT p.network, p.tx_hash, p.status, p.http_status_paid, p.payload_non_empty,
                   to_char(p.attempted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at
            FROM x402_l1_purchases p
            WHERE p.tx_hash IS NOT NULL
              AND lower(p.tx_hash) IN (SELECT jsonb_array_elements_text(${lowered}::jsonb))
              AND p.status = 'settled'
              AND ${sql.raw(publicPurchaseVisible("p"))}`),
        ),
      );
    },
  };
}

export function productionWalletMonthDeps(): WalletMonthDeps | null {
  const db = getDb();
  if (!db) return null;
  return {
    ...walletMonthReaders(db),
    listingRecord: async (q) => {
      const snapshot = await getDeliveryFeedSnapshotCached(db);
      const row = pickDeliveryRow(snapshot.rows, q);
      return row ? { field: bazaarDeliveryFieldFromFeedRow(row), purchase_networks: row.window_purchase_networks } : null;
    },
    retention: { rawDays: RAW_RETENTION_DAYS, dailyDays: DAILY_RETENTION_DAYS },
  };
}

export function productionRefundBasisDeps(): RefundBasisDeps | null {
  const db = getDb();
  const base = productionAfterPayDeps();
  if (!db || !base) return null;
  return { ...base, ownPurchases: walletMonthReaders(db).ownPurchases };
}
