// ============================================================
// GET /api/v1/delivery/sellers.json?window_days=90（2027-01-01）。
// 掲載（url・method）× 払った網ごとに、窓内で最後に届いた購入 1 行。件数・率は出さない。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { l1CountsOf, type PurchaseInput } from "@/lib/decision/seller-facts";
import { l1WindowPurchasesFeed90DistinctSql, purchaseInputFromL1WindowRow } from "@/lib/decision/l1-window-purchases";
import { buildRecordSides } from "@/lib/sellers/board";
import { listingDeclaredSchemaMinSql, toRowFacts } from "@/lib/sellers/reader";
import { feedListedIn, type FeedListedIn } from "./listed-in";
import type { DeliverySellersQuery } from "./sellers-feed-query";
import { compareFeedRows, decodeFeedCursor, encodeFeedCursor } from "./sellers-feed-query";
import { networkFilterIds } from "@/lib/observatory/chains";
import {
  DELIVERY_FEED_LICENSE,
  DELIVERY_FEED_LICENSE_URL,
  DELIVERY_FEED_METHOD_URL,
  DELIVERY_FEED_PAGE_SIZE,
  feedRowChainKeys,
  lastDeliveredPurchaseOf,
  purchaseRowsForFeedChain,
  type Db,
} from "./sellers-feed";

export const DELIVERY_FEED_90_WINDOW_DAYS = 90;

// 外の読み手がいる。変える前に知らせる。
export const DELIVERY_FEED_90_PUBLIC_ROW_KEYS = [
  "url",
  "method",
  "network",
  "last_delivered_at",
  "last_delivered_network",
  "last_delivered_pay_to",
  "last_delivered_tx",
  "record_url",
  "listed",
] as const;

export type DeliveryFeed90Row = {
  endpoint_id: string;
  url: string;
  method: string;
  network: string | null;
  listed_in: FeedListedIn | null;
  listed: boolean;
  last_delivered_at: string | null;
  last_delivered_network: string | null;
  last_delivered_pay_to: string | null;
  last_delivered_tx: string | null;
  record_url: string;
};

export type DeliveryFeed90PublicRow = Pick<DeliveryFeed90Row, (typeof DELIVERY_FEED_90_PUBLIC_ROW_KEYS)[number]>;

export type DeliveryFeed90Payload = {
  as_of: string;
  window_days: typeof DELIVERY_FEED_90_WINDOW_DAYS;
  method_url: string;
  license: string;
  license_url: string;
  row_count: number;
  total_rows: number;
  next_cursor: string | null;
  rows: DeliveryFeed90PublicRow[];
};

export type DeliveryFeed90Snapshot = {
  as_of: string;
  rows: DeliveryFeed90Row[];
};

const WINDOW_INTERVAL_90 = sql`(${DELIVERY_FEED_90_WINDOW_DAYS} * interval '1 day')`;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v) as unknown;
      return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

type FeedEndpointBucket = {
  meta: Record<string, unknown>;
  purchases: Record<string, unknown>[];
  facts: ReturnType<typeof toRowFacts>[];
};

function group90Rows(flat: Record<string, unknown>[]): {
  byEp: Map<string, FeedEndpointBucket>;
  sidesMap: Map<string, ReturnType<typeof buildRecordSides>>;
} {
  const byEp = new Map<string, FeedEndpointBucket>();
  for (const r of flat) {
    const id = String(r.endpoint_id);
    if (!byEp.has(id)) {
      byEp.set(id, { meta: r, purchases: [], facts: [] });
    }
    if (r.attempted_at != null && r.attempted_at !== "") {
      byEp.get(id)!.purchases.push(r);
      byEp.get(id)!.facts.push(
        toRowFacts({
          ...r,
          method: r.row_method ?? r.method,
          declared_input: r.row_declared_input ?? r.declared_input,
          has_auth_nonce: r.has_nonce ?? r.has_auth_nonce,
        }),
      );
    }
  }
  const sidesMap = new Map<string, ReturnType<typeof buildRecordSides>>();
  for (const [id, { facts }] of byEp) {
    sidesMap.set(id, buildRecordSides(facts));
  }
  return { byEp, sidesMap };
}

function purchaseInputsForFeedChain(
  pRows: readonly Record<string, unknown>[],
  chain: string | null,
  sides: ReturnType<typeof buildRecordSides> | null | undefined,
  meta: Record<string, unknown>,
): PurchaseInput[] {
  return purchaseRowsForFeedChain(pRows, chain).map((r) =>
    purchaseInputFromL1WindowRow({ ...r, network: str(r.purchase_network) }, sides),
  );
}

export async function loadFeed90WindowRows(db: Db): Promise<{ flat: Record<string, unknown>[]; windowSqlMs: number }> {
  const epSub = sql`
    SELECT e.id, e.resource_url, coalesce(e.method, 'GET') AS method, e.network, e.status, e.source,
           e.declared_input, ${listingDeclaredSchemaMinSql} AS declared_schema_min, e.id::text AS endpoint_id
    FROM x402_endpoints e
    WHERE (e.status = 'active' OR e.status = 'delisted')
      AND EXISTS (
        SELECT 1 FROM x402_l1_purchases pu
        WHERE pu.endpoint_id = e.id
          AND pu.attempted_at > now() - ${WINDOW_INTERVAL_90}
          AND ${sql.raw(deliveredPredicate("pu"))}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      )
  `;
  const t0 = performance.now();
  const raw = await db.execute(sql`
    WITH active AS (${epSub}),
    purchases AS (${l1WindowPurchasesFeed90DistinctSql(sql`SELECT id FROM active`, DELIVERY_FEED_90_WINDOW_DAYS)})
    SELECT a.resource_url, a.method, a.network, a.status, a.source, a.declared_schema_min, a.declared_input, a.endpoint_id,
           p.attempted_at, p.status, p.latency_ms, p.http_status_paid, p.payload_non_empty, p.l2_schema, p.tx_hash,
           p.network AS purchase_network, p.attempted_at_utc, p.content_type, p.l2_detail, p.live_output_node, p.live_output_example, p.body_head, p.request_meta,
           p.amount_units, p.payer, p.pay_to, p.asset, p.has_nonce, p.settlement_confirmed,
           p.method AS row_method, p.schema_min, p.declared_input AS row_declared_input, p.meta_min, p.unpaid_status, p.selection, p.settlement_verify_reason,
           p.settlement_verified_at, p.listing_max_timeout, p.declares_headers, p.path_template, p.challenge_min,
           p.declared_amount, p.declared_pay_to, p.paid_content_type, p.receipt_present, p.receipt_success,
           p.receipt_error_reason, p.example_input
    FROM active a
    LEFT JOIN purchases p ON p.endpoint_id = a.endpoint_id
    ORDER BY a.resource_url, a.method, a.network NULLS FIRST, p.attempted_at DESC NULLS LAST, p.tx_hash NULLS LAST, a.endpoint_id ASC
  `);
  return { flat: rowsOf(raw), windowSqlMs: performance.now() - t0 };
}

export async function readDeliverySellersFeed90Snapshot(db: Db): Promise<DeliveryFeed90Snapshot> {
  const asOf = new Date().toISOString();
  const { flat } = await loadFeed90WindowRows(db);
  const { byEp, sidesMap } = group90Rows(flat);
  const rows: DeliveryFeed90Row[] = [];
  const entries = [...byEp.values()];
  entries.sort((a, b) =>
    compareFeedRows(
      { url: String(a.meta.resource_url), method: String(a.meta.method), network: str(a.meta.network), endpoint_id: String(a.meta.endpoint_id) },
      { url: String(b.meta.resource_url), method: String(b.meta.method), network: str(b.meta.network), endpoint_id: String(b.meta.endpoint_id) },
    ),
  );
  const countInput = (meta: Record<string, unknown>) => ({
    declaredSchema: asRecord(meta.declared_schema_min),
    method: str(meta.method),
    declaredInput: asRecord(meta.declared_input),
  });
  for (const { meta, purchases: pRows } of entries) {
    const endpointId = String(meta.endpoint_id);
    const sides = sidesMap.get(endpointId);
    const source = String(meta.source);
    const listedIn = feedListedIn(source);
    const listed = String(meta.status) === "active";
    const resourceUrl = String(meta.resource_url);
    const recordUrl = `https://vet402.com/observatory/e/${endpointId}`;
    for (const chainKey of feedRowChainKeys(pRows)) {
      if (chainKey === null) continue;
      const chainRows = purchaseRowsForFeedChain(pRows, chainKey);
      const counts = l1CountsOf(purchaseInputsForFeedChain(pRows, chainKey, sides, meta), countInput(meta));
      if (counts.last_delivered_at == null) continue;
      const fromPurchase = lastDeliveredPurchaseOf(chainRows, counts.last_delivered_at);
      if (
        fromPurchase.last_delivered_tx_30d == null ||
        fromPurchase.last_delivered_pay_to_30d == null ||
        fromPurchase.last_delivered_network_30d == null
      ) {
        continue;
      }
      rows.push({
        endpoint_id: endpointId,
        url: resourceUrl,
        method: String(meta.method),
        network: chainKey,
        listed_in: listedIn,
        listed,
        last_delivered_at: counts.last_delivered_at,
        last_delivered_network: fromPurchase.last_delivered_network_30d,
        last_delivered_pay_to: fromPurchase.last_delivered_pay_to_30d,
        last_delivered_tx: fromPurchase.last_delivered_tx_30d,
        record_url: recordUrl,
      });
    }
  }
  rows.sort((a, b) => compareFeedRows(a, b));
  return { as_of: asOf, rows };
}

export function rowMatchesNetwork90(row: DeliveryFeed90Row, network: string): boolean {
  const ids = networkFilterIds(network);
  if (ids.length === 0) return false;
  const lower = ids.map((id) => id.toLowerCase());
  const paid = (row.network ?? "").toLowerCase();
  return lower.some((id) => id === paid);
}

function filter90Rows(all: DeliveryFeed90Row[], query: DeliverySellersQuery): DeliveryFeed90Row[] {
  let out = all;
  if (query.network) {
    out = out.filter((r) => rowMatchesNetwork90(r, query.network!));
  }
  if (query.listedIn !== null) out = out.filter((r) => r.listed_in === query.listedIn);
  return out;
}

export function deliveryFeed90PublicRow(row: DeliveryFeed90Row): DeliveryFeed90PublicRow {
  const {
    url,
    method,
    network,
    last_delivered_at,
    last_delivered_network,
    last_delivered_pay_to,
    last_delivered_tx,
    record_url,
    listed,
  } = row;
  return {
    url,
    method,
    network,
    last_delivered_at,
    last_delivered_network,
    last_delivered_pay_to,
    last_delivered_tx,
    record_url,
    listed,
  };
}

export function paginateDeliveryFeed90Rows(
  filtered: DeliveryFeed90Row[],
  cursor: { url: string; method: string; network: string | null; endpoint_id: string } | null,
  pageSize: number = DELIVERY_FEED_PAGE_SIZE,
): { page: DeliveryFeed90Row[]; next_cursor: string | null } {
  let start = 0;
  if (cursor) {
    start = filtered.findIndex((r) => {
      const cmp = compareFeedRows(r, cursor);
      if (cmp !== 0) return cmp > 0;
      return r.endpoint_id > cursor.endpoint_id;
    });
    if (start < 0) start = filtered.length;
  }
  const page = filtered.slice(start, start + pageSize);
  const last = page[page.length - 1];
  const next =
    start + pageSize < filtered.length && last
      ? encodeFeedCursor({
          url: last.url,
          method: last.method,
          network: last.network,
          endpoint_id: last.endpoint_id,
          window_days: DELIVERY_FEED_90_WINDOW_DAYS,
        })
      : null;
  return { page, next_cursor: next };
}

export function buildDeliveryFeed90Payload(snapshot: DeliveryFeed90Snapshot, query: DeliverySellersQuery): DeliveryFeed90Payload {
  const filtered = filter90Rows(snapshot.rows, query);
  const rawCursor = query.cursor ? decodeFeedCursor(query.cursor) : null;
  const cursor = rawCursor === "invalid" ? null : rawCursor;
  const { page, next_cursor } = paginateDeliveryFeed90Rows(filtered, cursor, DELIVERY_FEED_PAGE_SIZE);
  return {
    as_of: snapshot.as_of,
    window_days: DELIVERY_FEED_90_WINDOW_DAYS,
    method_url: DELIVERY_FEED_METHOD_URL,
    license: DELIVERY_FEED_LICENSE,
    license_url: DELIVERY_FEED_LICENSE_URL,
    row_count: page.length,
    total_rows: filtered.length,
    next_cursor,
    rows: page.map(deliveryFeed90PublicRow),
  };
}

export async function readDeliverySellersFeed90(db: Db, query: DeliverySellersQuery): Promise<DeliveryFeed90Payload> {
  const snapshot = await readDeliverySellersFeed90Snapshot(db);
  return buildDeliveryFeed90Payload(snapshot, query);
}

/** pg テスト: 90 日窓の SQL 行数・時間の測定用。 */
export async function loadFeed90WindowRowsTiming(db: Db): Promise<number> {
  const { windowSqlMs } = await loadFeed90WindowRows(db);
  return windowSqlMs;
}