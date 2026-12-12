// ============================================================
// readThrough、DiscoverSellerRefundPayTosOptions、discoverSellerRefundPayTos、readSellerRefundStats、readPayToRefundStats を export する。
// 入口: readThrough、DiscoverSellerRefundPayTosOptions、discoverSellerRefundPayTos、readSellerRefundStats、readPayToRefundStats。
// ============================================================
import { sql } from "drizzle-orm";
import { BASE_BLOCK_TIME_SCHEDULE, timestampOfBlock } from "@/lib/chain/block-clock";
import { getDb } from "@/lib/db/client";
import { refundsSubTimingSink, timedDbExecute } from "@/lib/db/miss-timing";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { getIndexerCheckpoint } from "@/lib/db/owner-index";
import { classifySellerRow } from "@/lib/sellers/fix-modes";
import { sellerHostResourceKeyWhere, sellerHostSql } from "@/lib/sellers/host";
import {
  isExcludedPayTo,
  refundRowNeedsSellerSide,
  refundStats,
  type RefundPurchase,
  type RefundStats,
  type RefundTransfer,
} from "@/lib/sellers/refunds";
import {
  getCachedDiscoverRefundPayTos,
  setCachedDiscoverRefundPayTos,
} from "@/lib/sellers/discover-cache";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { activeBlindBasePayerAddressesFromDb, baseOwnPayerAddressesMerged } from "@/lib/sellers/payers";
import { readSellerFailureDays, sellerRowColumnsSql, toRowFacts } from "@/lib/sellers/reader";

const SCOPE = "payer_refunds:eip155:8453";

type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

/** Base の返金索引をどの時刻まで読んだか（索引の checkpoint のブロック時刻）。/reliability も使う。 */
export async function readThrough(): Promise<string | null> {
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

export type DiscoverSellerRefundPayTosOptions = { skipCache?: boolean };

async function discoverSellerRefundPayTosUncached(db: Db, host: string): Promise<string[]> {
  const rows = rowsOf(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT DISTINCT lower(pu.pay_to) AS pay_to
        FROM x402_endpoints e
        JOIN x402_l1_purchases pu ON pu.endpoint_id = e.id
        WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
          AND pu.status = 'settled' AND pu.pay_to IS NOT NULL AND ${BASE_ROW}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      `),
    ),
  );
  return rows.map((r) => String(r.pay_to));
}

/** ホストの settled 購入から受取先 payTo を発見する（sellerHostResourceKeyWhere 1 本）。 */
export async function discoverSellerRefundPayTos(
  db: Db,
  host: string,
  options?: DiscoverSellerRefundPayTosOptions,
): Promise<string[]> {
  const sub = refundsSubTimingSink();
  const tDiscover = performance.now();
  try {
    if (!options?.skipCache) {
      const cached = getCachedDiscoverRefundPayTos(host);
      if (cached !== undefined) return cached;
    }
    const payTos = await discoverSellerRefundPayTosUncached(db, host);
    if (!options?.skipCache) setCachedDiscoverRefundPayTos(host, payTos);
    return payTos;
  } finally {
    if (sub) sub.discover = performance.now() - tDiscover;
  }
}

/**
 * 返金集計に要る軽い列だけ（sellerRowColumnsSql と同じ式）。重い分類の列（jsonb の要約）は、isBadPaid が
 * sellerSide を読む行にだけ後で読む。本番 2026-11-29: payTo 1つの 526 行で 309〜641 ms → 13 ms、分類が要るのは 1 行。
 */
const REFUND_LIGHT_COLUMNS = sql`
  pu.endpoint_id::text AS endpoint_id,
  pu.status,
  pu.http_status_paid,
  pu.tx_hash,
  to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
  pu.network,
  pu.amount_units, pu.pay_to, pu.payer,
  pu.payload_non_empty`;

async function queryRefundPurchases(db: Db, extraWhere: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> {
  const sub = refundsSubTimingSink();
  const t0 = performance.now();
  try {
    return rowsOf(
      await timedDbExecute(() =>
        db.execute(sql`
          SELECT pu.id::text AS id, ${sellerHostSql(sql`e.resource_key`)} AS host, ${REFUND_LIGHT_COLUMNS}
          FROM x402_l1_purchases pu
          JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.status = 'settled' AND pu.network IS NOT NULL AND pu.pay_to IS NOT NULL
            AND ${sql.raw(publicPurchaseVisible("pu"))}
            ${extraWhere}
        `),
      ),
    );
  } finally {
    if (sub) sub.stats_purchases = performance.now() - t0;
  }
}

/** 分類に要る全列（売り手ページと同じ）を、購入 id を指して読む。 */
async function readClassifyRows(db: Db, purchaseIds: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
  const ids = JSON.stringify([...new Set(purchaseIds)]);
  const rows = rowsOf(
    await db.execute(sql`
      SELECT pu.id::text AS id, ${sellerRowColumnsSql}
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.id IN (SELECT (jsonb_array_elements_text(${ids}::jsonb))::uuid)
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    `),
  );
  return new Map(rows.map((r) => [String(r.id), r]));
}

async function loadRefundPurchases(
  db: Db,
  extraWhere: ReturnType<typeof sql>,
  ownPayers: ReadonlySet<string>,
): Promise<RefundPurchase[]> {
  const purchaseRows = await queryRefundPurchases(db, extraWhere);

  const out: RefundPurchase[] = [];
  for (const row of purchaseRows) {
    const payTo = String(row.pay_to ?? "").toLowerCase();
    if (!payTo || isExcludedPayTo(payTo)) continue;
    const facts = toRowFacts(row);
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
      // isBadPaid reads sellerSide only when refundRowNeedsSellerSide is true. Those rows are classified below.
      sellerSide: false,
      txHash: facts.txHash,
    });
  }

  const needs = out.filter((p) => refundRowNeedsSellerSide(p, ownPayers));
  const sub = refundsSubTimingSink();
  if (needs.length === 0) {
    if (sub) sub.stats_failure_days = 0;
    return out;
  }

  const endpointIds = [...new Set(needs.map((p) => p.endpointId))];
  const tFailure = performance.now();
  let classifyRows: Map<string, Record<string, unknown>>;
  let failureDays: Map<string, Set<string>>;
  try {
    [classifyRows, failureDays] = await Promise.all([
      timedDbExecute(() => readClassifyRows(db, needs.map((p) => p.id))) as Promise<Map<string, Record<string, unknown>>>,
      timedDbExecute(() => readSellerFailureDays(db, endpointIds)) as Promise<Map<string, Set<string>>>,
    ]);
  } finally {
    // Wall time of the classify read and the failure-day read, which now run together.
    if (sub) sub.stats_failure_days = performance.now() - tFailure;
  }

  for (const p of needs) {
    const row = classifyRows.get(p.id);
    if (!row) continue;
    const facts = toRowFacts(row);
    const days = failureDays.get(facts.endpointId);
    const classified = classifySellerRow(facts, { sellerFailureDays: days ? [...days] : [] });
    p.sellerSide = classified.bucket === "seller";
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
    const ownPayers = await baseOwnPayerAddressesMerged(db);
    const hidden = await activeBlindBasePayerAddressesFromDb(db);
    const publicPayers = new Set([...ownPayers].filter((a) => !hidden.has(a.toLowerCase())));
    const kept = [...new Set(payTos.map((p) => p.toLowerCase()).filter((p) => p && !isExcludedPayTo(p)))];
    if (kept.length === 0) return refundStats([], [], readThrough, [], publicPayers);
    const extraWhere = sql` AND lower(pu.pay_to) IN (${sql.join(kept.map((p) => sql`${p}::text`), sql`, `)})`;
    const [purchases, transfers] = await Promise.all([
      loadRefundPurchases(db, extraWhere, publicPayers),
      loadRefundTransfers(db, kept),
    ]);
    return refundStats(purchases, transfers, readThrough, kept, publicPayers);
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
    // Sequential on purpose: run in parallel on neon-http, discover took 137 ms p50 instead of 96 ms
    // (production probe, Nov 29), which cost more than the 17 ms read_through it overlapped.
    const read_through = await readThrough();
    const payTos = await discoverSellerRefundPayTos(db, host);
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
