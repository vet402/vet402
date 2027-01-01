// ============================================================
// GET /api/v1/delivery/sellers.json?window_days=90（2027-01-01）。
// 掲載（url・method）× 払った網ごとに、窓内で最後に届いた購入 1 行。件数・率は出さない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { feedListedIn, type FeedListedIn } from "./listed-in";
import type { DeliverySellersQuery } from "./sellers-feed-query";
import { compareFeedRows, decodeFeedCursor, encodeFeedCursor } from "./sellers-feed-query";
import { networkFilterIds } from "@/lib/observatory/chains";
import {
  canonicalFeedPurchaseChain,
  DELIVERY_FEED_LICENSE,
  DELIVERY_FEED_LICENSE_URL,
  DELIVERY_FEED_METHOD_URL,
  DELIVERY_FEED_PAGE_SIZE,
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

/**
 * 掲載 × 払った網ごとに、窓内で最後に届いた購入 1 行。届いたかは deliveredPredicate（isDelivered と同じ規則）が SQL で決める。
 * 判定用の欄（本文・402 の中身）は読まない。この一覧には出さず、読むと本番で 4 秒かかった。
 */
export function latestDelivered90Sql(): SQL {
  return sql`
    SELECT DISTINCT ON (pu.endpoint_id, pu.network)
           pu.endpoint_id, pu.network, pu.attempted_at, pu.pay_to, pu.tx_hash
    FROM x402_l1_purchases pu
    WHERE pu.attempted_at > now() - ${WINDOW_INTERVAL_90}
      AND ${sql.raw(deliveredPredicate("pu"))}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.endpoint_id, pu.network, pu.attempted_at DESC, pu.tx_hash DESC
  `;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** 新しい順。同じ網の旧い綴りが 2 行に分かれた時は、先に来た方（新しい方）を使う。 */
async function loadFeed90Rows(db: Db): Promise<Record<string, unknown>[]> {
  const raw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_url, coalesce(e.method, 'GET') AS method, e.status, e.source,
           latest.network AS purchase_network, latest.attempted_at::text AS attempted_at, latest.pay_to, latest.tx_hash
    FROM (${latestDelivered90Sql()}) latest
    INNER JOIN x402_endpoints e ON e.id = latest.endpoint_id
    WHERE e.status = 'active' OR e.status = 'delisted'
    ORDER BY latest.attempted_at DESC, latest.tx_hash ASC NULLS LAST
  `);
  return rowsOf(raw);
}

export async function readDeliverySellersFeed90Snapshot(db: Db): Promise<DeliveryFeed90Snapshot> {
  const asOf = new Date().toISOString();
  const rows: DeliveryFeed90Row[] = [];
  const seen = new Set<string>();
  for (const r of await loadFeed90Rows(db)) {
    const endpointId = String(r.endpoint_id);
    const network = canonicalFeedPurchaseChain(str(r.purchase_network));
    if (network === null) continue;
    const key = `${endpointId}|${network}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = toIsoUtc(str(r.attempted_at));
    const payTo = str(r.pay_to);
    const tx = str(r.tx_hash);
    if (at === null || payTo === null || tx === null) continue;
    rows.push({
      endpoint_id: endpointId,
      url: String(r.resource_url),
      method: String(r.method),
      network,
      listed_in: feedListedIn(String(r.source)),
      listed: String(r.status) === "active",
      last_delivered_at: at,
      last_delivered_network: network,
      last_delivered_pay_to: payTo,
      last_delivered_tx: tx,
      record_url: `https://vet402.com/observatory/e/${endpointId}`,
    });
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
