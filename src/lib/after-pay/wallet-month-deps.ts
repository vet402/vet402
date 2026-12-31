// 本番の読み手（財布の月の一覧と 1 件の返金の根拠）。読むだけ。書かない。
//   settlements: 盲検中の財布の行は外す（/resolve の settlementPayerPublic と同じ一致を、財布ごとに 1 回だけ引く）。
//   settlement_daily: 畳まれた日の件数（tx なし）。表が無ければ null。
//   x402_l1_purchases: vet402 自身の購入を tx で引く。公開してよい行（publicPurchaseVisible）の settled だけ。
//   掲載の記録: after-pay と同じ delivery 欄のスナップショット（pickDeliveryRow）。
// 生の応答の本文・支払いのペイロード・402 の本文の列は読まない（raw_response_meta は 202 の後の届いた印だけを述語で読む）。
// settlements.source は内部でだけ使い、応答に出さない（/resolve も出さない）。DB が無ければ null（route は 503）。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { bazaarDeliveryFieldFromFeedRow } from "@/lib/delivery/bazaar-field";
import { getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { toCaip2 } from "@/lib/observatory/chains";
import { asyncResultDeliveredPredicate } from "@/lib/observatory/delivery";
import { DAILY_RETENTION_DAYS, RAW_RETENTION_DAYS } from "@/lib/settlements/rollup";
import { rowsOf } from "@/lib/settlements/upsert";
import { pickDeliveryRow, productionAfterPayDeps } from "./deps";
import type { OwnPurchase, RefundBasisDeps, WalletMonthDeps, WalletSettlementRow } from "./wallet-month";

type Db = NonNullable<ReturnType<typeof getDb>>;

// 月の範囲は (payer_id, block_time) の索引に乗る形で書く（2026-12-08 確認役: jsonb の IN は索引を使わず全件を読んでいた。
// 本番 EXPLAIN で 0 件の財布でも 1.9〜19 秒）。block_time が NULL の行だけ observed_at で月に入れる（coalesce と同じ集合）。
function idList(ids: readonly string[]) {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

const ROW_COLUMNS = sql`s.purchase_id, s.chain, s.tx_hash, s.payee, s.payee_id, s.asset, s.amount, s.endpoint_id,
  coalesce(s.block_time, s.observed_at) AS at_ts, s.attribution, s.source`;

/** 盲検中の財布か（その財布の行は盲検が明けるまで全部出さない）。settlementPayerPublic と同じ一致（payer か chain:payer）。 */
async function blindPayerActive(db: Db, payerIds: readonly string[]): Promise<boolean> {
  // payer は大文字まじりで保存されている行がある（本番 29,262 行のうち 5,650 行・12/08 読み取り専用で確認）ので lower() で比べる。
  // 比べ方は 1 つの IN にまとめ、部分索引 x402_l1_purchases_blind_payer_idx (lower(payer), blind_until) WHERE blind_until IS NOT NULL に乗る
  // （12/08 オーナー承認で本番に作成・EXPLAIN で Index Scan 0.04 ms）。
  const keys = [...new Set(payerIds.flatMap((id) => [id.slice(id.lastIndexOf(":") + 1).toLowerCase(), id.toLowerCase()]))];
  const r = rowsOf<{ one: number }>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT 1 AS one
        FROM x402_l1_purchases bp
        -- blind-allow: reads active blind payers only, to drop that wallet's rows from the public wallet month report
        WHERE bp.payer IS NOT NULL AND bp.blind_until IS NOT NULL AND bp.blind_until > now()
          AND lower(bp.payer) IN (${idList(keys)})
        LIMIT 1`),
    ),
  );
  return r.length > 0;
}

export function walletMonthReaders(db: Db): Pick<WalletMonthDeps, "settlements" | "countsOnly" | "ownPurchases"> {
  // 1 回の問い合わせで一覧と件数の両方が盲検を引く。同じ財布なら 1 回だけ読む。
  const blindCache = new Map<string, Promise<boolean>>();
  const blind = (ids: readonly string[]) => {
    const key = ids.join(",");
    let p = blindCache.get(key);
    if (!p) {
      p = blindPayerActive(db, ids);
      blindCache.set(key, p);
    }
    return p;
  };
  return {
    settlements: async (q) => {
      if (q.payerIds.length === 0 || (await blind(q.payerIds))) return { rows: [] };
      const n = q.max + 1;
      const f = q.from.toISOString();
      const t = q.to.toISOString();
      // payer_id ごとに索引を逆向きに読み LIMIT（Merge Append）。block_time が NULL の行は別の枝で読む。
      const perPayer = q.payerIds.map(
        (id) => sql`(SELECT ${ROW_COLUMNS} FROM settlements s
          WHERE s.payer_id = ${id} AND s.block_time >= ${f}::timestamptz AND s.block_time < ${t}::timestamptz
          ORDER BY s.block_time DESC, purchase_id DESC NULLS LAST LIMIT ${n})`,
      );
      const nullBlock = sql`(SELECT ${ROW_COLUMNS} FROM settlements s
          WHERE s.payer_id IN (${idList(q.payerIds)}) AND s.block_time IS NULL
            AND s.observed_at >= ${f}::timestamptz AND s.observed_at < ${t}::timestamptz
          ORDER BY s.observed_at DESC, purchase_id DESC NULLS LAST LIMIT ${n})`;
      // 月の全件数は数えない: 払いの多い財布で count が 2 秒かかった（本番 EXPLAIN・12/08）。max + 1 行で「もっとある」だけを知る。
      const rows = await timedDbExecute(() =>
          db.execute(sql`
            SELECT u.purchase_id, u.chain, u.tx_hash, u.payee, u.payee_id, u.asset, u.amount,
                   to_char(u.at_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
                   u.attribution, u.source,
                   coalesce(e.canonical_url, e.resource_url) AS url, e.method
            FROM (
              SELECT * FROM (${sql.join([...perPayer, nullBlock], sql` UNION ALL `)}) m
              ORDER BY m.at_ts DESC, m.purchase_id LIMIT ${n}
            ) u
            LEFT JOIN x402_endpoints e ON e.id = u.endpoint_id
            ORDER BY u.at_ts DESC, u.purchase_id`),
      );
      return { rows: rowsOf<WalletSettlementRow>(rows) };
    },
    countsOnly: async (q) => {
      try {
        if (q.payerIds.length === 0 || (await blind(q.payerIds))) return { payments: 0, days: 0 };
        // 一意索引 settlement_daily_key の先頭は day なので、1 か月ぶんの全部の財布の行（およそ 20 万行）を
        // 読んでから財布で絞ることになる。settlement_daily_payer_day_idx (payer_id, day) に乗る
        // （12/08 オーナー承認で本番に作成・EXPLAIN で Bitmap Index Scan 0.09 ms。作る前は Seq Scan 30〜130 ms）。
        const r = rowsOf<{ n: number; days: number }>(
          await timedDbExecute(() =>
            db.execute(sql`
              SELECT coalesce(sum(n), 0)::int AS n, count(DISTINCT day)::int AS days
              FROM settlement_daily
              WHERE day >= ${q.from.toISOString().slice(0, 10)}::date AND day < ${q.to.toISOString().slice(0, 10)}::date
                AND payer_id IN (${idList(q.payerIds)})`),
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
      const lowered = [...new Set(txs.map((t) => t.tx.toLowerCase()))];
      const networks = [...new Set(txs.map((t) => toCaip2(t.network) ?? t.network))];
      // 202 の後に結果を取りに行って届いた行は asyncResultDeliveredPredicate（delivery.ts・規則 2026-12-08.2）で読む。
      return rowsOf<OwnPurchase>(
        await timedDbExecute(() =>
          db.execute(sql`
            SELECT p.network, p.tx_hash, p.status, p.http_status_paid, p.payload_non_empty,
                   ${sql.raw(asyncResultDeliveredPredicate("p"))} AS async_result_delivered,
                   CASE WHEN ${sql.raw(asyncResultDeliveredPredicate("p"))} THEN p.raw_response_meta->'asyncResult'->>'fetchedAt' END AS async_result_fetched_at,
                   to_char(p.attempted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at
            FROM x402_l1_purchases p
            WHERE p.tx_hash IS NOT NULL
              AND p.network IN (${idList(networks)})
              AND lower(p.tx_hash) IN (${idList(lowered)})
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
