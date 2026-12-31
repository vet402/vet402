// ============================================================
// GET /api/v1/observatory/delivery-feed — settled 行の JSON 頁送り（2026-11-30 WO-21）。
//
// 母集団・列の値は delivery.csv と同じ（deliveryCsvValuesFromRow）。窓は最大 366 日固定。
// カーソルは attempted_at のマイクロ秒テキストと purchase_id（corrections と同型の落とし穴を避ける）。
// ============================================================
import { sql } from "drizzle-orm";
import { executeWithLocalStatementTimeout } from "@/lib/db/execute-with-statement-timeout";
import { type getDb } from "@/lib/db/client";
import { SITE_URL } from "@/lib/site-url";
import { plainName } from "@/lib/api/ignored-query";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { asyncResultDeliveredPredicate, heldReasonSql } from "@/lib/observatory/delivery";
import {
  DELIVERY_CSV_COLUMN_NOTES,
  type DeliveryExportDbRow,
  deliveryCsvValuesFromRow,
} from "@/lib/observatory/delivery-export";
import { DELIVERY_VALUES, deliveryOutcomeOf, type DeliveryValue } from "@/lib/observatory/delivery-values";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

export const DELIVERY_FEED_WINDOW_DAYS = 366;
export const DELIVERY_FEED_DEFAULT_LIMIT = 500;
export const DELIVERY_FEED_MAX_LIMIT = 1000;
/** Per-query cap while paging (export CSV uses the global export slot instead). */
export const DELIVERY_FEED_STATEMENT_TIMEOUT_MS = 10_000;

export { DELIVERY_CSV_COLUMN_NOTES as DELIVERY_FEED_DEFINITIONS };

export type DeliveryFeedCursor = { attemptedAt: string; purchaseId: string };

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP_SHAPE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

function isRealTimestamp(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/.exec(text);
  if (!m) return false;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  const back = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
  if (
    y < 1 ||
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi ||
    back.getUTCSeconds() !== sec
  ) {
    return false;
  }
  if (m[7] !== undefined) {
    const oh = Number(m[8]);
    const om = m[9] === undefined ? 0 : Number(m[9]);
    if (oh > 15 || om > 59) return false;
  }
  return true;
}

export function encodeDeliveryFeedCursor(row: { attemptedAt: string; purchaseId: string }): string {
  return Buffer.from(`${row.attemptedAt}|${row.purchaseId}`, "utf8").toString("base64url");
}

/** 形の合わないカーソルは null（route が 400 にする）。 */
export function decodeDeliveryFeedCursor(raw: string): DeliveryFeedCursor | null {
  if (raw.length === 0 || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const bar = text.lastIndexOf("|");
  if (bar <= 0) return null;
  const attemptedAt = text.slice(0, bar);
  const purchaseId = text.slice(bar + 1);
  if (!TIMESTAMP_SHAPE.test(attemptedAt) || !UUID_SHAPE.test(purchaseId) || !isRealTimestamp(attemptedAt)) {
    return null;
  }
  return { attemptedAt, purchaseId };
}

export type DeliveryFeedQuery = {
  after: DeliveryFeedCursor | null;
  limit: number;
  /** null = 3 値すべて。 */
  delivery: ReadonlySet<DeliveryValue> | null;
};

export function parseDeliveryFeedLimit(raw: string | null): number | "invalid" {
  if (raw === null) return DELIVERY_FEED_DEFAULT_LIMIT;
  if (!/^[0-9]{1,4}$/.test(raw)) return "invalid";
  const n = Number(raw);
  if (n < 1 || n > DELIVERY_FEED_MAX_LIMIT) return "invalid";
  return n;
}

/** Wrong query names this route suggests in 400 invalid_query (did_you_mean). */
export function deliveryFeedQueryGuess(name: string): string | null {
  const p = plainName(name);
  if (p === "cursor" || p === "pagetoken" || p === "startingafter" || p === "next") return "after";
  if (p === "pagesize" || p === "perpage") return "limit";
  return null;
}

export function buildDeliveryFeedNextUrl(opts: {
  next: string | null;
  limit: number;
  delivery: ReadonlySet<DeliveryValue> | null;
}): string | null {
  if (opts.next === null) return null;
  const url = new URL(`${SITE_URL}/api/v1/observatory/delivery-feed`);
  url.searchParams.set("after", opts.next);
  url.searchParams.set("limit", String(opts.limit));
  if (opts.delivery !== null && opts.delivery.size > 0) {
    url.searchParams.set("delivery", [...opts.delivery].sort().join(","));
  }
  return url.toString();
}

export function parseDeliveryFeedDelivery(raw: string | null): ReadonlySet<DeliveryValue> | null | "invalid" {
  if (raw === null) return null;
  if (raw === "") return "invalid";
  const parts = raw.split(",");
  if (parts.length === 0) return "invalid";
  const seen = new Set<string>();
  const out = new Set<DeliveryValue>();
  for (const p of parts) {
    if (p === "" || seen.has(p)) return "invalid";
    if (!(DELIVERY_VALUES as readonly string[]).includes(p)) return "invalid";
    seen.add(p);
    out.add(p as DeliveryValue);
  }
  return out;
}

type DeliveryFeedDbRow = DeliveryExportDbRow & { attempted_at_us: string };

const rowsOf = <T>(raw: unknown) =>
  (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];

async function deliveryFeedWindowStartIso(db: AppDb): Promise<string> {
  const rows = rowsOf<{ window_start: string }>(
    await executeWithLocalStatementTimeout(
      db,
      DELIVERY_FEED_STATEMENT_TIMEOUT_MS,
      sql`
      SELECT to_char(
        (now() - make_interval(days => ${DELIVERY_FEED_WINDOW_DAYS}::int)) AT TIME ZONE 'utc',
        'YYYY-MM-DD"T"HH24:MI:SS"Z"'
      ) AS window_start
    `,
    ),
  );
  return rows[0]?.window_start ?? "";
}

function rowMatchesDelivery(row: DeliveryExportDbRow, filter: ReadonlySet<DeliveryValue> | null): boolean {
  if (!filter) return true;
  const outcome = deliveryOutcomeOf({
    status: row.status,
    httpStatusPaid: row.http_status_paid,
    payloadNonEmpty: row.payload_non_empty,
    asyncResultDelivered: row.async_result_delivered === true,
  });
  return outcome !== null && filter.has(outcome.delivery);
}

async function fetchDeliveryFeedBatch(
  db: AppDb,
  after: DeliveryFeedCursor | null,
  limit: number,
): Promise<DeliveryFeedDbRow[]> {
  const afterCond =
    after === null
      ? sql`true`
      : sql`(pu.attempted_at, pu.id) > (${after.attemptedAt}::timestamptz, ${after.purchaseId}::uuid)`;
  const raw = await executeWithLocalStatementTimeout(
    db,
    DELIVERY_FEED_STATEMENT_TIMEOUT_MS,
    sql`
    SELECT pu.id::text AS purchase_id,
           to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
           to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS attempted_at_us,
           pu.latency_ms,
           CASE WHEN pu.latency_ms IS NULL THEN NULL ELSE
             to_char(
               (date_trunc('milliseconds', pu.attempted_at + pu.latency_ms * interval '1 millisecond' + interval '999 microseconds'))
                 AT TIME ZONE 'utc',
               'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           END AS observed_at,
           e.resource_key,
           pu.network,
           pu.status,
           pu.http_status_paid,
           CASE WHEN jsonb_typeof(pu.raw_response_meta->'bodyBytes') = 'number'
                THEN pu.raw_response_meta->>'bodyBytes' END AS body_bytes,
           pu.payload_non_empty,
           -- 2026-12-08: 202 の結果を後で取りに行き届いたと確かめた行（isDelivered の asyncResultDelivered・state の l1.delivered と同じ）。
           (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered,
           (${sql.raw(heldReasonSql("pu"))}) AS held_reason,
           pu.tx_hash,
           pu.payer
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.status = 'settled'
      AND pu.attempted_at >= now() - make_interval(days => ${DELIVERY_FEED_WINDOW_DAYS}::int)
      AND ${afterCond}
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
    ORDER BY pu.attempted_at ASC, pu.id ASC
    LIMIT ${limit}
  `,
  );
  return rowsOf<DeliveryFeedDbRow>(raw);
}

export type DeliveryFeedPage = {
  items: ReturnType<typeof deliveryCsvValuesFromRow>[];
  next: string | null;
  /** after が窓より古く、頭から返したときだけ。 */
  windowStart: string | null;
};

export async function listDeliveryFeedPage(
  db: AppDb,
  query: DeliveryFeedQuery,
): Promise<DeliveryFeedPage> {
  const windowStart = await deliveryFeedWindowStartIso(db);
  let after = query.after;
  let windowStartNotice: string | null = null;
  if (after !== null && after.attemptedAt < windowStart) {
    after = null;
    windowStartNotice = windowStart;
  }

  const target = query.limit + 1;
  const collected: ReturnType<typeof deliveryCsvValuesFromRow>[] = [];
  const cursorTrail: DeliveryFeedCursor[] = [];
  let dbAfter = after;
  const batch = Math.min(Math.max(query.limit, 50), 2000);

  while (collected.length < target) {
    const rows = await fetchDeliveryFeedBatch(db, dbAfter, batch);
    if (rows.length === 0) break;
    for (const row of rows) {
      if (!rowMatchesDelivery(row, query.delivery)) continue;
      collected.push(deliveryCsvValuesFromRow(row));
      cursorTrail.push({ attemptedAt: row.attempted_at_us, purchaseId: row.purchase_id });
      if (collected.length >= target) break;
    }
    const last = rows[rows.length - 1]!;
    dbAfter = { attemptedAt: last.attempted_at_us, purchaseId: last.purchase_id };
    if (rows.length < batch) break;
  }

  const hasMore = collected.length > query.limit;
  const items = hasMore ? collected.slice(0, query.limit) : collected;
  const lastReturned = hasMore ? cursorTrail[query.limit - 1]! : cursorTrail[cursorTrail.length - 1];
  const next =
    hasMore && lastReturned
      ? encodeDeliveryFeedCursor({ attemptedAt: lastReturned.attemptedAt, purchaseId: lastReturned.purchaseId })
      : null;

  return { items, next, windowStart: windowStartNotice };
}

/** EXPLAIN 用: 本体と同じ WHERE・ORDER BY。 */
export function deliveryFeedExplainSql(): string {
  return `
    SELECT pu.id
    FROM x402_l1_purchases pu
    WHERE pu.status = 'settled'
      AND pu.attempted_at >= now() - make_interval(days => ${DELIVERY_FEED_WINDOW_DAYS})
      AND ${publicPurchaseVisible("pu")}
      AND ${notDeliveryLedgerPurchaseSql("pu")}
    ORDER BY pu.attempted_at ASC, pu.id ASC
    LIMIT 1`;
}

/** A-L10: delivery_failed / delivery_refunded rows in the public changes feed only when the linked purchase is public. */
export function publicDeliveryEventVisible(eventsAlias: string): string {
  const pu = "pu_deliv_evt";
  return `(
    ${eventsAlias}.event_type NOT IN ('delivery_failed', 'delivery_refunded')
    OR (
      ${eventsAlias}.event_type = 'delivery_failed'
      AND (${eventsAlias}.new_value->>'purchaseId') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM x402_l1_purchases ${pu}
        WHERE ${pu}.id = (${eventsAlias}.new_value->>'purchaseId')::uuid
          AND ${publicPurchaseVisible(pu)}
      )
    )
    OR (
      ${eventsAlias}.event_type = 'delivery_refunded'
      AND EXISTS (
        SELECT 1 FROM x402_l1_purchases ${pu}
        WHERE ${pu}.endpoint_id = ${eventsAlias}.endpoint_id
          AND lower(${pu}.pay_to) = lower(${eventsAlias}.new_value->>'payTo')
          AND ${pu}.status = 'settled'
          AND ${publicPurchaseVisible(pu)}
      )
    )
  )`;
}