// GET /api/v1/kys — 1 ホストの公開記録を 1 つの JSON にまとめる（読むだけ）。
// 各フィールドの出どころは既存の公開 API・export と同じ関数・同じ SQL 述語のみ使う。
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { toCaip2 } from "@/lib/observatory/chains";
import { erc8004AgentColumnSql } from "@/lib/observatory/erc8004-export-agent";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import { verifiedPayToByNetworkOf } from "@/lib/decision/seller-facts";
import { SELLER_EXPORT_OUTCOMES, type SellerExportOutcome } from "@/lib/sellers/export";
import { sellerHostResourceKeyWhere } from "@/lib/sellers/host";
import { readSellerExportForHost } from "@/lib/sellers/reader";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { SITE_URL } from "@/lib/site-url";

type Db = NonNullable<ReturnType<typeof getDb>>;

export const KYS_VERIFIED_PAY_TO_MAX = 50;
const KYS_VERIFIED_PAY_TO_SQL_LIMIT = KYS_VERIFIED_PAY_TO_MAX * 2;


const PAID_STATUS_SQL = PAID_ATTEMPT_STATUSES.map((s) => `'${s.replace(/[^a-z_]/g, "")}'`).join(",");

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export type KysL1Window = {
  attempts: number;
  settled: number;
  delivered: number;
  last_attempt_at: string | null;
};

export type KysSellerRecord = {
  host: string;
  /** x402_endpoints の active 行数（ホスト一致・全 network）。404 は total=0。 */
  listings: { total: number; by_network: Record<string, number> };
  /** GET /api/v1/check の verified_pay_to_by_network と同じ verifiedPayToByNetworkOf（配達行の最新・網ごと）。 */
  payTo: ReturnType<typeof verifiedPayToByNetworkOf>;
  /** その host の出品がカタログに初めて載った時刻（active 行の min(first_seen_at)）。 */
  firstSeenAt: string | null;
  /** delivery.csv と同じ deliveredPredicate。attempts は PAID_ATTEMPT_STATUSES（state と同じ）。 */
  l1: { all_time: KysL1Window; last_30_days: KysL1Window };
  /** /api/v1/sellers/export.csv の outcome と同じ classifySellerRow（出品ごとの最新行）。 */
  outcomes: Record<SellerExportOutcome, number>;
  /** export の erc8004_agent 列と同じ erc8004AgentColumnSql（payTo 一致・CAIP）。 */
  erc8004: { count: number; agents: string[] };
  /** その host の出品・購入に関する correction_log の行数。 */
  corrections: number;
  as_of: string;
  record_url: string;
  method_url: string;
};

function l1WindowOf(row: Record<string, unknown> | undefined): KysL1Window {
  if (!row) return { attempts: 0, settled: 0, delivered: 0, last_attempt_at: null };
  const at = row.last_attempt_at;
  return {
    attempts: Number(row.attempts ?? 0),
    settled: Number(row.settled ?? 0),
    delivered: Number(row.delivered ?? 0),
    last_attempt_at: typeof at === "string" ? toIsoUtc(at) : null,
  };
}

/** Host-level paid-attempt counts (same SQL as the l1 field on GET /api/v1/kys). */
export async function readHostL1Window(db: Db, host: string, windowDays: number | null): Promise<KysL1Window> {
  return countL1ForHost(db, host, windowDays);
}

async function countL1ForHost(db: Db, host: string, windowDays: number | null): Promise<KysL1Window> {
  const windowSql =
    windowDays === null
      ? sql``
      : sql`AND pu.attempted_at > now() - make_interval(days => ${windowDays})`;
  const delivered = deliveredPredicate("pu");
  const rows = rowsOf(
    await db.execute(sql`
      SELECT count(*)::int AS attempts,
             count(*) FILTER (WHERE pu.status = 'settled')::int AS settled,
             count(*) FILTER (WHERE ${sql.raw(delivered)})::int AS delivered,
             max(pu.attempted_at) FILTER (WHERE ${sql.raw(publicPurchaseVisible("pu"))})::text AS last_attempt_at
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
        AND pu.status IN (${sql.raw(PAID_STATUS_SQL)})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        ${windowSql}
    `),
  );
  return l1WindowOf(rows[0]);
}

function outcomeCountsOf(rows: { outcome: string }[]): Record<SellerExportOutcome, number> {
  const out = Object.fromEntries(SELLER_EXPORT_OUTCOMES.map((k) => [k, 0])) as Record<SellerExportOutcome, number>;
  for (const r of rows) {
    const o = r.outcome as SellerExportOutcome;
    if (SELLER_EXPORT_OUTCOMES.includes(o)) out[o] += 1;
  }
  return out;
}

/** ホストに active 出品が無ければ null（404 not_in_catalog）。 */
export async function readKysSellerRecord(db: Db, host: string): Promise<KysSellerRecord | null> {
  const as_of = new Date().toISOString();

  const activeCheck = rowsOf(
    await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_endpoints e
      WHERE e.status = 'active' AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
    `),
  );
  if (Number(activeCheck[0]?.n ?? 0) === 0) return null;

  const listingsByNetP = db.execute(sql`
    SELECT coalesce(e.network, '') AS network, count(*)::int AS n
    FROM x402_endpoints e
    WHERE e.status = 'active' AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
    GROUP BY 1
  `);
  const firstSeenP = db.execute(sql`
    SELECT min(e.first_seen_at)::text AS first_seen
    FROM x402_endpoints e
    WHERE e.status = 'active' AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
  `);
  const verifiedPayToP = db.execute(sql`
    SELECT tx_hash, pay_to, network, attempted_at FROM (
      SELECT DISTINCT ON (pu.network, CASE WHEN pu.pay_to ~* '^0x' THEN lower(pu.pay_to) ELSE pu.pay_to END)
             pu.tx_hash, pu.pay_to, pu.network, pu.attempted_at::text AS attempted_at, pu.attempted_at AS attempted_ts
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
        AND ${sql.raw(deliveredPredicate("pu"))}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND pu.pay_to IS NOT NULL AND pu.network IS NOT NULL
      ORDER BY pu.network, CASE WHEN pu.pay_to ~* '^0x' THEN lower(pu.pay_to) ELSE pu.pay_to END, pu.attempted_at DESC, pu.id DESC
    ) latest
    ORDER BY attempted_ts DESC,
             network,
             CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END LIMIT ${KYS_VERIFIED_PAY_TO_SQL_LIMIT}
  `);
  const l1AllP = countL1ForHost(db, host, null);
  const l130P = countL1ForHost(db, host, 30);
  const correctionsP = db.execute(sql`
    SELECT count(*)::int AS n FROM correction_log c
    WHERE (
      c.subject_type = 'endpoint'
      AND c.subject_id IN (SELECT e.id::text FROM x402_endpoints e WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)})
    ) OR (
      c.subject_type = 'purchase'
      AND c.subject_id IN (
        SELECT pu.id::text FROM x402_l1_purchases pu
        JOIN x402_endpoints e ON e.id = pu.endpoint_id
        WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      )
    )
  `);
  const exportRowsP = readSellerExportForHost(db, host);
  const erc8004P = db.execute(sql`
    SELECT DISTINCT sub.agent AS agent FROM (
      SELECT (${sql.raw(`(${erc8004AgentColumnSql("pu")})`)}) AS agent
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)} AND pu.pay_to IS NOT NULL
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ) sub WHERE sub.agent IS NOT NULL ORDER BY sub.agent
  `);

  const [listingsByNet, firstSeenRows, verifiedPayToRows, l1All, l130, correctionsRows, erc8004Rows, exportRows] =
    await Promise.all([
      listingsByNetP,
      firstSeenP,
      verifiedPayToP,
      l1AllP,
      l130P,
      correctionsP,
      erc8004P,
      exportRowsP,
    ]);

  let total = 0;
  const by_network: Record<string, number> = {};
  for (const r of rowsOf(listingsByNet)) {
    const netRaw = String(r.network ?? "");
    const net = toCaip2(netRaw) ?? (netRaw === "" ? "unknown" : netRaw);
    const n = Number(r.n ?? 0);
    by_network[net] = (by_network[net] ?? 0) + n;
    total += n;
  }

  const agents = rowsOf(erc8004Rows)
    .map((r) => (typeof r.agent === "string" ? r.agent : null))
    .filter((a): a is string => a !== null);

  const firstSeenRaw = rowsOf(firstSeenRows)[0]?.first_seen;
  const firstSeenAt =
    typeof firstSeenRaw === "string" && firstSeenRaw !== "" ? toIsoUtc(firstSeenRaw) : null;

  return {
    host,
    listings: { total, by_network },
    payTo: verifiedPayToByNetworkOf(rowsOf(verifiedPayToRows), KYS_VERIFIED_PAY_TO_MAX),
    firstSeenAt,
    l1: { all_time: l1All, last_30_days: l130 },
    outcomes: outcomeCountsOf(exportRows),
    erc8004: { count: agents.length, agents },
    corrections: Number(rowsOf(correctionsRows)[0]?.n ?? 0),
    as_of,
    record_url: `${SITE_URL}/sellers/${encodeURIComponent(host)}`,
    method_url: `${SITE_URL}/observatory/methodology`,
  };
}