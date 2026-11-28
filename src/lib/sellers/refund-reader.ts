import { sql, type SQL } from "drizzle-orm";
import { BASE_BLOCK_TIME_SCHEDULE, timestampOfBlock } from "@/lib/chain/block-clock";
import { getDb } from "@/lib/db/client";
import { refundsSubTimingSink, timedDbExecute } from "@/lib/db/miss-timing";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { getIndexerCheckpoint } from "@/lib/db/owner-index";
import { classifySellerRow } from "@/lib/sellers/fix-modes";
import {
  sellerHostResourceKeyWhere,
  sellerHostResourceKeyWhereCensusOnly,
  sellerHostResourceKeyWhereIndexedPrefix,
  sellerHostSql,
} from "@/lib/sellers/host";
import { isExcludedPayTo, refundStats, type RefundPurchase, type RefundStats, type RefundTransfer } from "@/lib/sellers/refunds";
import { readSellerFailureDays, sellerRowColumnsSql, toRowFacts } from "@/lib/sellers/reader";

const SCOPE = "payer_refunds:eip155:8453";

type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

async function readThrough(): Promise<string | null> {
  const sub = refundsSubTimingSink();
  const t0 = performance.now();
  try {
    const checkpoint = (await timedDbExecute(() => getIndexerCheckpoint(SCOPE))) as bigint | null;
    if (checkpoint === null) return null;
    const secs = timestampOfBlock(BASE_BLOCK_TIME_SCHEDULE, checkpoint);
    return new Date(secs * 1000).toISOString();
  } finally {
    if (sub) sub.through = performance.now() - t0;
  }
}

const BASE_ROW = sql`coalesce(pu.network, '') IN ('eip155:8453', 'base', '')`;

function mapTransfer(row: Record<string, unknown>): RefundTransfer {
  return {
    chain: String(row.chain),
    txHash: String(row.tx_hash),
    logIndex: Number(row.log_index),
    from: String(row.from_address).toLowerCase(),
    to: String(row.to_address).toLowerCase(),
    amount: String(row.amount),
    blockTime: new Date(String(row.block_time)).toISOString(),
  };
}

function discoverPayTosSql(hostWhere: SQL): ReturnType<typeof sql> {
  return sql`
    SELECT DISTINCT lower(pu.pay_to) AS pay_to
    FROM x402_endpoints e
    JOIN x402_l1_purchases pu ON pu.endpoint_id = e.id
    WHERE ${hostWhere}
      AND pu.status = 'settled' AND pu.pay_to IS NOT NULL AND ${BASE_ROW}
  `;
}

async function discoverPayTosWithWhere(db: Db, hostWhere: SQL): Promise<string[]> {
  const rows = rowsOf(await timedDbExecute(() => db.execute(discoverPayTosSql(hostWhere))));
  return rows.map((r) => String(r.pay_to));
}

/** ホストの settled 購入から受取先 payTo を発見する（索引前置→0 件または census 取りこぼしなら lower 前置）。 */
export async function discoverSellerRefundPayTos(db: Db, host: string): Promise<string[]> {
  const sub = refundsSubTimingSink();
  const tDiscover = performance.now();
  const resourceKey = sql`e.resource_key`;
  const lowerWhere = sellerHostResourceKeyWhere(resourceKey, host);
  try {
    const indexedWhere = sellerHostResourceKeyWhereIndexedPrefix(resourceKey, host);
    let payTos = await discoverPayTosWithWhere(db, indexedWhere);
    if (payTos.length === 0) {
      payTos = await discoverPayTosWithWhere(db, lowerWhere);
      return payTos;
    }
    const censusMiss = rowsOf(
      await timedDbExecute(() =>
        db.execute(sql`
          SELECT 1 FROM x402_endpoints e
          WHERE ${sellerHostResourceKeyWhereCensusOnly(resourceKey, host)}
            AND NOT (${indexedWhere})
          LIMIT 1
        `),
      ),
    );
    if (censusMiss.length > 0) {
      payTos = await discoverPayTosWithWhere(db, lowerWhere);
    }
    return payTos;
  } finally {
    if (sub) sub.discover = performance.now() - tDiscover;
  }
}

async function queryRefundPurchases(db: Db, extraWhere: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> {
  const sub = refundsSubTimingSink();
  const t0 = performance.now();
  try {
    return rowsOf(
      await timedDbExecute(() =>
        db.execute(sql`
          SELECT pu.id::text AS id, ${sellerHostSql(sql`e.resource_key`)} AS host, ${sellerRowColumnsSql}
          FROM x402_l1_purchases pu
          JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.status = 'settled' AND pu.network IS NOT NULL AND pu.pay_to IS NOT NULL
            ${extraWhere}
        `),
      ),
    );
  } finally {
    if (sub) sub.stats_purchases = performance.now() - t0;
  }
}

async function loadRefundPurchases(db: Db, extraWhere: ReturnType<typeof sql>): Promise<RefundPurchase[]> {
  const purchaseRows = await queryRefundPurchases(db, extraWhere);
  const endpointIds = [...new Set(purchaseRows.map((r) => String(r.endpoint_id)))];
  const sub = refundsSubTimingSink();
  const tFailure = performance.now();
  let failureDays: Map<string, Set<string>>;
  try {
    failureDays =
      endpointIds.length === 0
        ? new Map<string, Set<string>>()
        : ((await timedDbExecute(() => readSellerFailureDays(db, endpointIds))) as Map<string, Set<string>>);
  } finally {
    if (sub) sub.stats_failure_days = performance.now() - tFailure;
  }

  const out: RefundPurchase[] = [];
  for (const row of purchaseRows) {
    const payTo = String(row.pay_to ?? "").toLowerCase();
    if (!payTo || isExcludedPayTo(payTo)) continue;
    const facts = toRowFacts(row);
    const days = failureDays.get(facts.endpointId);
    const classified = classifySellerRow(facts, { sellerFailureDays: days ? [...days] : [] });
    const sellerSide = classified.bucket === "seller";
    out.push({
      id: String(row.id),
      endpointId: facts.endpointId,
      host: String(row.host ?? ""),
      status: String(row.status),
      network: String(row.network ?? ""),
      payer: String(row.payer ?? "").toLowerCase(),
      payTo,
      amountUnits: String(row.amount_units ?? "0"),
      attemptedAt: facts.attemptedAt,
      httpStatusPaid: row.http_status_paid === null || row.http_status_paid === undefined ? null : Number(row.http_status_paid),
      payloadNonEmpty:
        row.payload_non_empty === null || row.payload_non_empty === undefined
          ? undefined
          : Boolean(row.payload_non_empty),
      sellerSide,
      txHash: facts.txHash,
    });
  }
  return out;
}

async function loadRefundTransfers(db: Db, kept: string[]): Promise<RefundTransfer[]> {
  const list = sql.join(kept.map((p) => sql`${p}::text`), sql`, `);
  const sub = refundsSubTimingSink();
  const t0 = performance.now();
  try {
    const transferRows = rowsOf(
      await timedDbExecute(() =>
        db.execute(sql`
          SELECT chain, tx_hash, log_index, from_address, to_address, amount, block_time
          FROM x402_payer_refund_transfers
          WHERE lower(from_address) IN (${list})
        `),
      ),
    );
    return transferRows.map(mapTransfer).filter((t) => !isExcludedPayTo(t.from));
  } finally {
    if (sub) sub.stats_transfers = performance.now() - t0;
  }
}

/** payTo の集合に払った購入を、ホストをまたいで全部読み、その payTo からの送金と合わせて payTo ごとに数える。 */
async function statsForPayTos(db: Db, payTos: string[], readThrough: string | null): Promise<RefundStats> {
  const sub = refundsSubTimingSink();
  const t0 = performance.now();
  try {
    const kept = [...new Set(payTos.map((p) => p.toLowerCase()).filter((p) => p && !isExcludedPayTo(p)))];
    if (kept.length === 0) return refundStats([], [], readThrough, []);
    const extraWhere = sql` AND lower(pu.pay_to) IN (${sql.join(kept.map((p) => sql`${p}::text`), sql`, `)})`;
    const [purchases, transfers] = await Promise.all([
      loadRefundPurchases(db, extraWhere),
      loadRefundTransfers(db, kept),
    ]);
    return refundStats(purchases, transfers, readThrough, kept);
  } finally {
    if (sub) sub.stats = performance.now() - t0;
  }
}

/**
 * 売り手ページ用。そのホストの購入が払った payTo ごとの数字（payTo 単位・ホストに振り分けない）。
 * 表がまだ無い（42P01）ときは null。
 */
export async function readSellerRefundStats(
  db: Db,
  filter: { host: string } | { payTo: string },
): Promise<RefundStats | null> {
  try {
    if ("payTo" in filter) {
      const read_through = await readThrough();
      return await statsForPayTos(db, [filter.payTo], read_through);
    }
    const host = filter.host.toLowerCase();
    const [read_through, payTos] = await Promise.all([readThrough(), discoverSellerRefundPayTos(db, host)]);
    return await statsForPayTos(db, payTos, read_through);
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

/** 判定 API 用（まだ結線しない）: 1つの payTo の数字。 */
export async function readPayToRefundStats(db: Db, payTo: string): Promise<RefundStats | null> {
  return readSellerRefundStats(db, { payTo });
}
