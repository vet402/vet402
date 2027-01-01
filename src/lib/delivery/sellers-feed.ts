// ============================================================
// GET /api/v1/delivery/sellers.json の読み手（2026-10-28・点検 H1–H4）。
// 全量スナップショットを 1 本で読み、絞り込みとページは JS。キャッシュは sellers-feed-cache.ts。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { L1_WINDOW_DAYS } from "@/lib/decision/rules";
import { l1CountsOf, SIGNED_STATUSES, type PurchaseInput } from "@/lib/decision/seller-facts";
import {
  L1_WINDOW_PURCHASE_LIMIT,
  l1WindowPurchasesFeedJoinSql,
  purchaseInputFromL1WindowRow,
} from "@/lib/decision/l1-window-purchases";
import { toCaip2, networkFilterIds } from "@/lib/observatory/chains";
import { buildRecordSides, type RecordSides } from "@/lib/sellers/board";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { listingDeclaredSchemaMinSql, toRowFacts } from "@/lib/sellers/reader";
import { feedListedIn, type FeedListedIn } from "./listed-in";
import { feedPriceUsd } from "./feed-price";
import type { DeliverySellersQuery } from "./sellers-feed-query";
import { compareFeedRows, decodeFeedCursor, encodeFeedCursor } from "./sellers-feed-query";
import { DELIVERY_RATE_FORMULA, deliveryRate, type DeliveryRateBand } from "./delivery-rate";
import { hostFromListingUrl, isDeliveredPurchaseRow, policyAllowsFromDeliveredRows } from "./pay-policy-hints";

export type Db = NonNullable<ReturnType<typeof getDb>>;

export const DELIVERY_FEED_RATE_PER_MIN = 30;
export const DELIVERY_FEED_PAGE_SIZE = 2000;
export const DELIVERY_FEED_WINDOW_DAYS = L1_WINDOW_DAYS;
export const DELIVERY_FEED_METHOD_URL = "https://vet402.com/observatory/methodology";
export const DELIVERY_FEED_LICENSE = "CC-BY-4.0";
export const DELIVERY_FEED_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";

// 外の読み手がいる。変える前に知らせる（last_delivered_* 4 欄・url・method・record_url）。
export const DELIVERY_FEED_PUBLIC_ROW_KEYS = [
  "url",
  "method",
  "network",
  "price_usd",
  "listed_in",
  "bazaar_payers_30d",
  "paid_attempts_30d",
  "delivered_30d",
  "settled_not_delivered_30d",
  "last_attempt_at_30d",
  "last_delivered_at",
  "last_delivered_at_30d",
  "last_delivered_network_30d",
  "last_delivered_pay_to_30d",
  "last_delivered_tx_30d",
  "delivery_rate_lower_bps_30d",
  "delivery_rate_band_30d",
  "record_url",
] as const;

export type DeliveryFeedRow = {
  endpoint_id: string;
  url: string;
  method: string;
  network: string | null;
  price_usd: number | null;
  listed_in: FeedListedIn | null;
  bazaar_payers_30d: number | null;
  paid_attempts_30d: number;
  delivered_30d: number;
  settled_not_delivered_30d: number;
  last_attempt_at_30d: string | null;
  last_delivered_at_30d: string | null;
  /** last_delivered_at_30d と同じ 1 件の購入の、払ったチェーン・払った payTo・取引。無ければ 3 つとも null。 */
  last_delivered_network_30d: string | null;
  last_delivered_pay_to_30d: string | null;
  last_delivered_tx_30d: string | null;
  record_url: string;
  /** Bazaar の行選択・説明用。掲載のチェーン。公開 JSON には出さない。 */
  listing_network: string | null;
  /** 絞り込み用。公開 JSON には出さない。 */
  window_purchase_networks: string[];
  /** policy 書き出し用。公開 JSON には出さない。 */
  host: string;
  policy_allows: { pay_to: string; network: string; max_amount_units: string; asset: string | null }[];
};

export type DeliveryFeedPublicRow = Omit<
  DeliveryFeedRow,
  "endpoint_id" | "listing_network" | "window_purchase_networks" | "host" | "policy_allows"
> & {
  /** last_delivered_at_30d と同じ値。期間は入れ物の window_days で読む形の利用者向け（withanchor/anchor#62）。 */
  last_delivered_at: string | null;
  /** 95% Wilson 下限（bps）。settled（delivered + settled_not_delivered）が 0 なら null。式は rate_formula。 */
  delivery_rate_lower_bps_30d: number | null;
  delivery_rate_band_30d: DeliveryRateBand;
};

export type DeliveryFeedPayload = {
  as_of: string;
  window_days: number;
  method_url: string;
  license: string;
  license_url: string;
  rate_formula: typeof DELIVERY_RATE_FORMULA;
  row_count: number;
  total_rows: number;
  next_cursor: string | null;
  rows: DeliveryFeedPublicRow[];
};

export type DeliveryFeedSnapshot = {
  as_of: string;
  rows: DeliveryFeedRow[];
};

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

const SIGNED_LIST = sql.join(
  [...SIGNED_STATUSES].map((s) => sql`${s}`),
  sql`, `,
);
const WINDOW_INTERVAL = sql`(${L1_WINDOW_DAYS} * interval '1 day')`;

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

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

export type DeliveryFeedSnapshotTiming = {
  windowSqlMs: number;
  assembleMs: number;
};

let lastSnapshotTiming: DeliveryFeedSnapshotTiming | null = null;

export function deliveryFeedSnapshotTiming(): DeliveryFeedSnapshotTiming | null {
  return lastSnapshotTiming;
}

type FeedEndpointBucket = {
  meta: Record<string, unknown>;
  purchases: Record<string, unknown>[];
  facts: ReturnType<typeof toRowFacts>[];
};

export async function loadFeedWindowRows(db: Db): Promise<{ flat: Record<string, unknown>[]; windowSqlMs: number }> {
  const activeEp = sql`
    SELECT e.id, e.resource_url, coalesce(e.method, 'GET') AS method, e.network, e.price_amount, e.price_asset, e.source,
           e.quality_payers_30d, ${listingDeclaredSchemaMinSql} AS declared_schema_min, e.declared_input, e.id::text AS endpoint_id
    FROM x402_endpoints e
    WHERE e.status = 'active'
      AND EXISTS (
        SELECT 1 FROM x402_l1_purchases pu
        WHERE pu.endpoint_id = e.id
          AND pu.attempted_at > now() - ${WINDOW_INTERVAL}
          AND pu.status IN (${SIGNED_LIST})
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      )
  `;
  const t0 = performance.now();
  const raw = await db.execute(sql`
    WITH active AS (${activeEp}),
    purchases AS (${l1WindowPurchasesFeedJoinSql(sql`SELECT id FROM active`)})
    SELECT a.resource_url, a.method, a.network, a.price_amount, a.price_asset, a.source, a.quality_payers_30d,
           a.declared_schema_min, a.declared_input, a.endpoint_id,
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

export function groupFeedWindowRows(flat: Record<string, unknown>[]): {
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

/**
 * last_delivered_at_30d が指す購入そのものから、払ったチェーン・payTo・取引を読む（別の購入の値と混ぜない）。
 * 時刻の一致する届いた行が無い、または 3 つのどれかが欠ける時は 3 つとも null。一覧の network は掲載のチェーンで、
 * 払ったチェーンと違うことがあるので、チェーンも一緒に出す。
 */
export function lastDeliveredPurchaseOf(
  pRows: readonly Record<string, unknown>[],
  lastDeliveredAt: string | null,
): Pick<DeliveryFeedRow, "last_delivered_network_30d" | "last_delivered_pay_to_30d" | "last_delivered_tx_30d"> {
  const none = { last_delivered_network_30d: null, last_delivered_pay_to_30d: null, last_delivered_tx_30d: null };
  if (lastDeliveredAt === null) return none;
  const at = Date.parse(lastDeliveredAt);
  for (const r of pRows) {
    if (!isDeliveredPurchaseRow(r)) continue;
    const iso = toIsoUtc(str(r.attempted_at));
    if (iso === null || Date.parse(iso) !== at) continue;
    const network = str(r.purchase_network);
    const payTo = str(r.pay_to);
    const tx = str(r.tx_hash);
    if (network === null || payTo === null || tx === null) return none;
    return {
      last_delivered_network_30d: toCaip2(network) ?? network,
      last_delivered_pay_to_30d: payTo,
      last_delivered_tx_30d: tx,
    };
  }
  return none;
}

function windowSignedPurchaseNetworks(pRows: Record<string, unknown>[]): string[] {
  const nets = new Set<string>();
  for (const r of pRows) {
    if (!SIGNED_STATUSES.has(String(r.status))) continue;
    const c = canonicalFeedPurchaseChain(str(r.purchase_network));
    if (c !== null) nets.add(c);
  }
  return [...nets];
}

/** 窓の購入行から払ったチェーン（CAIP-2）。旧い綴りは toCaip2 で揃える。 */
export function canonicalFeedPurchaseChain(raw: string | null | undefined): string | null {
  const s = str(raw);
  if (s === null) return null;
  return toCaip2(s) ?? s;
}

function purchaseChainFromRow(r: Record<string, unknown>): string | null {
  return canonicalFeedPurchaseChain(str(r.purchase_network));
}

/** 署名済み購入のあるチェーン（窓内）。1 出品あたり 1 行ずつ数える。 */
export function feedRowChainKeys(pRows: readonly Record<string, unknown>[]): (string | null)[] {
  const nets = new Set<string>();
  let nullChain = false;
  for (const r of pRows) {
    if (!SIGNED_STATUSES.has(String(r.status))) continue;
    const c = purchaseChainFromRow(r);
    if (c === null) nullChain = true;
    else nets.add(c);
  }
  const out: (string | null)[] = [...nets].sort((a, b) => a.localeCompare(b));
  if (nullChain) out.push(null);
  return out;
}

/** 行の払ったチェーンと掲載チェーンが一致するときだけ catalog から price_usd を出す。 */
export function deliveryFeedRowPriceUsd(
  chainKey: string | null,
  listingNetwork: string | null,
  priceAmount: string | null,
  priceAsset: string | null,
  listingRaw: string | null,
): number | null {
  return chainKey !== null && chainKey === listingNetwork
    ? feedPriceUsd(priceAmount, priceAsset, listingRaw)
    : null;
}

export function purchaseRowsForFeedChain(pRows: readonly Record<string, unknown>[], chain: string | null): Record<string, unknown>[] {
  return pRows.filter((r) => {
    const c = purchaseChainFromRow(r);
    if (chain === null) return c === null;
    return c === chain;
  });
}

function purchaseInputsForFeedChain(
  pRows: readonly Record<string, unknown>[],
  chain: string | null,
  sides: RecordSides | null | undefined,
): PurchaseInput[] {
  return purchaseRowsForFeedChain(pRows, chain).map((r) =>
    purchaseInputFromL1WindowRow({ ...r, network: str(r.purchase_network) }, sides),
  );
}

/** pg テスト: 窓 SQL 経路の PurchaseInput（sellerView 付き）。 */
export async function deliveryFeedWindowPurchaseInputs(db: Db): Promise<Map<string, PurchaseInput[]>> {
  const { flat } = await loadFeedWindowRows(db);
  const { byEp, sidesMap } = groupFeedWindowRows(flat);
  const out = new Map<string, PurchaseInput[]>();
  for (const [id, { purchases }] of byEp) {
    const sides = sidesMap.get(id)!;
    out.set(
      id,
      purchases.map((r) => purchaseInputFromL1WindowRow(r, sides)),
    );
  }
  return out;
}

/** pg テスト: 窓 SQL 行から buildRecordSides した分類表。 */
export async function deliveryFeedWindowRecordSides(db: Db, endpointId: string): Promise<ReturnType<typeof buildRecordSides>> {
  const { flat } = await loadFeedWindowRows(db);
  const { sidesMap } = groupFeedWindowRows(flat);
  return sidesMap.get(endpointId) ?? buildRecordSides([]);
}

/** 絞り込みなしの全量（窓 SQL 1 本 + 行ごとの buildRecordSides）。 */
export async function readDeliverySellersFeedSnapshot(db: Db): Promise<DeliveryFeedSnapshot> {
  const asOf = new Date().toISOString();
  const { flat, windowSqlMs } = await loadFeedWindowRows(db);
  const tAssemble = performance.now();
  const { byEp, sidesMap } = groupFeedWindowRows(flat);
  const assembleMs = performance.now() - tAssemble;
  lastSnapshotTiming = { windowSqlMs, assembleMs };

  const rows: DeliveryFeedRow[] = [];
  const entries = [...byEp.values()];
  entries.sort((a, b) =>
    compareFeedRows(
      {
        url: String(a.meta.resource_url),
        method: String(a.meta.method),
        network: str(a.meta.network),
        endpoint_id: String(a.meta.endpoint_id),
      },
      {
        url: String(b.meta.resource_url),
        method: String(b.meta.method),
        network: str(b.meta.network),
        endpoint_id: String(b.meta.endpoint_id),
      },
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
    const listed = feedListedIn(source);
    const quality = meta.quality_payers_30d;
    const bazaarPayers =
      listed === "bazaar" ? (quality == null || quality === "" ? null : Number(quality)) : null;
    const listingRaw = str(meta.network);
    const listingNetwork = listingRaw === null ? null : (toCaip2(listingRaw) ?? listingRaw);
    const resourceUrl = String(meta.resource_url);
    const purchaseNetwork = (r: Record<string, unknown>) => purchaseChainFromRow(r);
    const windowNets = windowSignedPurchaseNetworks(pRows);
    const host = hostFromListingUrl(resourceUrl);
    const recordUrl = `https://vet402.com/observatory/e/${endpointId}`;
    for (const chainKey of feedRowChainKeys(pRows)) {
      if (chainKey === null) continue;
      const chainRows = purchaseRowsForFeedChain(pRows, chainKey);
      const counts = l1CountsOf(purchaseInputsForFeedChain(pRows, chainKey, sides), countInput(meta));
      if (counts.paid_attempts === 0) continue;
      rows.push({
        endpoint_id: endpointId,
        url: resourceUrl,
        method: String(meta.method),
        network: chainKey,
        listing_network: listingNetwork,
        price_usd: deliveryFeedRowPriceUsd(chainKey, listingNetwork, str(meta.price_amount), str(meta.price_asset), listingRaw),
        listed_in: listed,
        bazaar_payers_30d: bazaarPayers,
        paid_attempts_30d: counts.paid_attempts,
        delivered_30d: counts.delivered,
        settled_not_delivered_30d: counts.settled_not_delivered,
        last_attempt_at_30d: counts.last_attempt_at_in_window,
        last_delivered_at_30d: counts.last_delivered_at,
        ...lastDeliveredPurchaseOf(chainRows, counts.last_delivered_at),
        record_url: recordUrl,
        window_purchase_networks: windowNets,
        host,
        policy_allows: policyAllowsFromDeliveredRows(chainRows, isDeliveredPurchaseRow, purchaseNetwork),
      });
    }
  }

  rows.sort((a, b) => compareFeedRows(a, b));
  return { as_of: asOf, rows };
}

/** sellers.json の network 絞り込み（行の払ったチェーン）。after-pay も同じ規則で読む。 */
export function rowMatchesNetwork(row: DeliveryFeedRow, network: string): boolean {
  const ids = networkFilterIds(network);
  if (ids.length === 0) return false;
  const lower = ids.map((id) => id.toLowerCase());
  const paid = (row.network ?? "").toLowerCase();
  return lower.some((id) => id === paid);
}

function filterRows(all: DeliveryFeedRow[], query: DeliverySellersQuery): DeliveryFeedRow[] {
  let out = all;
  if (query.network) out = out.filter((r) => rowMatchesNetwork(r, query.network!));
  if (query.minDelivered !== null) out = out.filter((r) => r.delivered_30d >= query.minDelivered!);
  if (query.listedIn !== null) out = out.filter((r) => r.listed_in === query.listedIn);
  return out;
}

export function paginateDeliveryFeedRows(
  filtered: DeliveryFeedRow[],
  cursor: { url: string; method: string; network: string | null; endpoint_id: string } | null,
  pageSize: number = DELIVERY_FEED_PAGE_SIZE,
): { page: DeliveryFeedRow[]; next_cursor: string | null } {
  let start = 0;
  if (cursor) {
    start = filtered.findIndex((r) => feedRowAfterCursor(r, cursor));
    if (start < 0) start = filtered.length;
  }
  const page = filtered.slice(start, start + pageSize);
  const last = page[page.length - 1];
  const next =
    start + pageSize < filtered.length && last
      ? encodeFeedCursor({ url: last.url, method: last.method, network: last.network, endpoint_id: last.endpoint_id, window_days: 30 })
      : null;
  return { page, next_cursor: next };
}

function feedRowAfterCursor(r: DeliveryFeedRow, cursor: { url: string; method: string; network: string | null; endpoint_id: string }): boolean {
  const cmp = compareFeedRows(r, cursor);
  if (cmp !== 0) return cmp > 0;
  return r.endpoint_id > cursor.endpoint_id;
}

export function deliveryFeedPublicRow(row: DeliveryFeedRow): DeliveryFeedPublicRow {
  const {
    endpoint_id: _id,
    listing_network: _listingNet,
    window_purchase_networks: _purchaseNets,
    host: _host,
    policy_allows: _policy,
    record_url,
    ...rest
  } = row;
  const rate = deliveryRate(row.delivered_30d, row.settled_not_delivered_30d);
  return {
    ...rest,
    last_delivered_at: row.last_delivered_at_30d,
    delivery_rate_lower_bps_30d: rate.lower_bps,
    delivery_rate_band_30d: rate.band,
    record_url,
  };
}

export function buildDeliveryFeedPayload(snapshot: DeliveryFeedSnapshot, query: DeliverySellersQuery): DeliveryFeedPayload {
  const filtered = filterRows(snapshot.rows, query);
  const cursor = query.cursor ? decodeFeedCursor(query.cursor) : null;
  const { page, next_cursor } = paginateDeliveryFeedRows(filtered, cursor === "invalid" ? null : cursor);
  return {
    as_of: snapshot.as_of,
    window_days: DELIVERY_FEED_WINDOW_DAYS,
    method_url: DELIVERY_FEED_METHOD_URL,
    license: DELIVERY_FEED_LICENSE,
    license_url: DELIVERY_FEED_LICENSE_URL,
    rate_formula: DELIVERY_RATE_FORMULA,
    row_count: page.length,
    total_rows: filtered.length,
    next_cursor,
    rows: page.map(deliveryFeedPublicRow),
  };
}

/** pg テスト用: キャッシュを使わずスナップショットから応答を組む。 */
export async function readDeliverySellersFeed(db: Db, query: DeliverySellersQuery): Promise<DeliveryFeedPayload> {
  const snapshot = await readDeliverySellersFeedSnapshot(db);
  return buildDeliveryFeedPayload(snapshot, query);
}

export { L1_WINDOW_PURCHASE_LIMIT };
