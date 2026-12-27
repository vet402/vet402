// The front page's one purchase and the decision facts beside it.
//
// The purchase is the delivered settled row with the latest attempted_at in the same window as
// GET /api/v1/observatory/export.csv?days=1 (src/app/api/v1/observatory/export.csv/route.ts),
// except only delivered L1 rows may appear on the home surface (C1).
// Window: the last day, the same excluded statuses, then status settled with a tx and a resource key.
// Ties keep the smaller purchase id, which is what the export's ascending (attempted_at, id)
// order yields when the reader keeps the first row of the latest time.
//
// The decision facts come from loadSellerFacts() on the purchase row's endpoint id, the same
// function the decision route uses, without recording a lookup and without an HTTP call back
// to this process. Resolving the URL again would pick another listing when one URL has two.
// A missing database, an empty window, or a row that cannot be formatted returns null.
// The page then draws no purchase. It does not print a zero or a stand-in.
// A thrown read is not cached. The caller turns that throw into null.
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { settlementAssetOf } from "@/components/site/HomeLedger";
import { getDb } from "@/lib/db/client";
import { l1BasisOf } from "@/lib/decision/rules";
import { loadSellerFacts } from "@/lib/decision/seller-facts";
import { explorerTxUrl, paymentChainLabel } from "@/lib/observatory/chains";
import {
  asyncResultDeliveredPredicate,
  deliveredPredicate,
  heldReasonSql,
  isDelivered,
  judgedSettledCount,
} from "@/lib/observatory/delivery";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { confirmedUnitsSql } from "@/lib/observatory/export-columns";
import { l2ReadingColumnsSql, l2ReadingOf } from "@/lib/observatory/l2-check";
import { HOME_FIRST_ANSWER_MAX_AGE_MS, PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { settlementSourceSql } from "@/lib/observatory/settlement-source";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** Statuses the public export leaves out. The route writes the same list. */
export const PUBLIC_EXPORT_EXCLUDED_STATUSES = ["budget_denied", "halted", "request_error", "in_flight"] as const;

export type HomeReceipt = {
  attemptedAt: string;
  date: string;
  time: string;
  host: string;
  path: string;
  url: string;
  network: string;
  chain: string;
  asset: string;
  amount: string;
  httpStatus: number | null;
  /** delivery.ts isDelivered: settled, 2xx except 202, body not recorded empty. */
  delivered: boolean;
  /** heldReasonSql returned a reason (a settled 4xx is settled_4xx). Not a failed delivery. */
  held: boolean;
  endpointId: string;
  l2: string;
  settlementSource: string;
  tx: string;
  txShort: string;
  txUrl: string | null;
  purchaseId: string;
  windowRows: number;
  /** Delivered settled rows in the window: the home names only delivered sellers (C1). */
  windowSettled: number;
  windowFrom: string;
  windowTo: string;
};

export type HomeDecision = {
  method: string;
  observatoryId: string;
  l0: { status: string; observedAt: string | null };
  l1: { attempts: number; settled: number; delivered: number; windowDays: number };
  l2: string;
};

export type HomeExample = {
  receipt: HomeReceipt;
  decision: HomeDecision | null;
  /** Newest settled rows in the same window, at most 5. The first is `receipt`. */
  latest: HomeReceipt[];
};

/**
 * The card's Delivered value. The HTTP status sits beside it, so the cell
 * does not also say "2xx", a code the first screen has not defined.
 */
export function cardDeliveredLabel(row: { held: boolean; delivered: boolean; httpStatus: number | null }): string {
  const text = deliveredLine(row).text;
  if (text === "yes, 2xx") return "Yes";
  if (text === "no 2xx") return "No";
  return text;
}

/**
 * The "This seller" row. Under 20 paid calls the count is the whole sample,
 * so the line says so instead of reading as a rate. `days` is the window phrase
 * the page keeps on one line.
 */
export function sellerRecordParts(
  delivered: number,
  attempts: number,
  windowDays: number,
): { lead: string; days: string; tail: string } {
  const d = fmt(delivered);
  const a = fmt(attempts);
  const days = `last ${fmt(windowDays)} days`;
  if (attempts < 20) {
    // 2026-11-10 オーナー: 全部届いた（N=M）ときに Only を付けると、満点の記録が悪く読める。小さい標本の印は N<M のときだけ。
    const only = delivered < attempts ? "Only " : "";
    return { lead: `${only}${d} of ${a} paid calls in the `, days, tail: " delivered." };
  }
  return { lead: `${d} of ${a} paid calls delivered, `, days, tail: "" };
}

/** The Delivered cell. `strong` matches the receipt: a negation is not bold beside the host. */
export function deliveredLine(row: { held: boolean; delivered: boolean; httpStatus: number | null }): { text: string; strong: boolean } {
  let text = "no 2xx";
  if (row.held) text = "held, inconclusive";
  else if (row.delivered) text = "yes, 2xx";
  else if (row.httpStatus === 202) text = "not confirmed, 202 accepted";
  else if (row.httpStatus !== null && row.httpStatus >= 200 && row.httpStatus < 300) text = "no, empty body";
  return { text, strong: !row.held && row.httpStatus !== 202 };
}

export const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * Lowest delivered share among chains with at least `minSettled` settled purchases.
 * The denominator is judgedSettledCount minus settledResultUnseen (202 Accepted or no HTTP answer, rules 2026-12-08.1),
 * the same one as deliveryRatePct. A chain with nothing left to judge is left out. Empty when no chain qualifies.
 */
export function lowestChainShareLine(
  chains: readonly { label: string; settled: number; delivered: number; inconclusiveSettled: number; settledResultUnseen?: number }[],
  minSettled = 100,
): string {
  const judgedOf = (c: (typeof chains)[number]) => judgedSettledCount(c.settled, c.inconclusiveSettled + (c.settledResultUnseen ?? 0));
  const eligible = chains.filter((c) => c.settled >= minSettled && judgedOf(c) > 0);
  if (eligible.length === 0) return "";
  const picked = eligible.reduce((a, b) => {
    const aShare = a.delivered / judgedOf(a);
    const bShare = b.delivered / judgedOf(b);
    return bShare < aShare ? b : a;
  });
  const judged = judgedOf(picked);
  return ` Lowest share among chains with ${minSettled} or more settled, over settled purchases that are not held and whose result vet402 saw: ${picked.label}, ${fmt(picked.delivered)} of ${fmt(judged)}.`;
}

/** Ledger units are 6-digit USD base units (spent_units / confirmed_units). */
export function unitsToAmount(units: string): string | null {
  if (!/^\d+$/.test(units)) return null;
  const s = units.padStart(7, "0");
  const whole = s.slice(0, -6).replace(/^0+(?=\d)/, "");
  const frac = s.slice(-6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

export function shortHash(tx: string): string {
  return tx.length > 14 ? `${tx.slice(0, 6)}…${tx.slice(-4)}` : tx;
}

function stamp(iso: string): { date: string; time: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(iso);
  return m ? { date: m[1], time: m[2] } : null;
}

/** "2026-10-22 00:02:27" from an ISO or Postgres timestamp. */
export function utc(iso: string | null | undefined, withSeconds = true): string {
  if (!iso) return "";
  const s = stamp(iso);
  if (!s) return iso;
  return `${s.date} ${withSeconds ? s.time : s.time.slice(0, 5)}`;
}

type ExportRow = {
  attempted_at?: string;
  resource_key?: string;
  network?: string;
  spent_units?: string;
  confirmed_units?: string;
  tx_hash?: string;
  http_status_paid?: string | null;
  payload_non_empty?: boolean | null;
  async_result_delivered?: boolean | null;
  held_reason?: string | null;
  endpoint_id?: string | null;
  l2_schema?: string | null;
  l2_reading?: string | null;
  settlement_source?: string | null;
  id?: string;
};

/** Ledger column l2_schema, and the decision words mapped onto that column. */
const L2_LEDGER = new Set(["match", "mismatch", "no_declaration", "not_checked"]);

export function ledgerL2Word(status: string | null | undefined): string {
  if (status === "conform") return "match";
  if (status === "undeclared") return "no_declaration";
  if (status && L2_LEDGER.has(status)) return status;
  return "not_checked";
}

function payloadFlag(v: unknown): boolean | null {
  if (v === true || v === false) return v;
  if (v === "true" || v === "t") return true;
  if (v === "false" || v === "f") return false;
  return null;
}

export function formatSettledReceipt(
  row: ExportRow,
  window: { rows: number; settled: number; from: string; to: string },
): HomeReceipt | null {
  const at = typeof row.attempted_at === "string" ? stamp(row.attempted_at) : null;
  const key = typeof row.resource_key === "string" ? row.resource_key : "";
  const tx = typeof row.tx_hash === "string" ? row.tx_hash : "";
  const id = typeof row.id === "string" ? row.id : "";
  const amount = unitsToAmount(String(row.confirmed_units || row.spent_units || ""));
  if (!at || !key || !tx || !id || !amount) return null;
  // 2026-11-11（3.8b-4）: Circle Gateway の共有バッチで決済した行は、tx_hash にバッチ tx が入っていても
  // この購入だけの tx ではない。辿れる tx の一覧（traceable-by-chain.ts）と同じく、ホームの受領にもしない。
  if (row.settlement_source === "circle_gateway") return null;
  const slash = key.indexOf("/");
  const host = slash === -1 ? key : key.slice(0, slash);
  const path = slash === -1 ? "/" : key.slice(slash);
  const network = typeof row.network === "string" ? row.network : "";
  const chain = paymentChainLabel(network);
  const httpRaw = row.http_status_paid == null ? "" : String(row.http_status_paid);
  const http = /^\d+$/.test(httpRaw) ? Number(httpRaw) : NaN;
  const httpStatus = Number.isInteger(http) && http > 0 ? http : null;
  const reading = typeof row.l2_reading === "string" && row.l2_reading !== "" ? row.l2_reading : "";
  const schema = typeof row.l2_schema === "string" && row.l2_schema !== "" ? row.l2_schema : "";
  const heldReason = typeof row.held_reason === "string" ? row.held_reason.trim() : "";
  const held = heldReason !== "";
  const delivered =
    !held &&
    isDelivered({
      status: "settled",
      httpStatusPaid: httpStatus,
      payloadNonEmpty: payloadFlag(row.payload_non_empty),
      asyncResultDelivered: row.async_result_delivered === true,
    });
  return {
    attemptedAt: row.attempted_at as string,
    date: at.date,
    time: at.time,
    host,
    path,
    url: `https://${key}`,
    network,
    chain,
    asset: settlementAssetOf(chain),
    amount,
    httpStatus,
    delivered,
    held,
    endpointId: typeof row.endpoint_id === "string" ? row.endpoint_id : "",
    l2: ledgerL2Word(reading || schema),
    settlementSource: typeof row.settlement_source === "string" ? row.settlement_source : "",
    tx,
    txShort: shortHash(tx),
    txUrl: explorerTxUrl(network, tx),
    purchaseId: id,
    windowRows: window.rows,
    windowSettled: window.settled,
    windowFrom: window.from,
    windowTo: window.to,
  };
}

const EXCLUDED_SQL = PUBLIC_EXPORT_EXCLUDED_STATUSES.map((s) => `'${s}'`).join(", ");

/** Same delivered judgement as the receipt card; held settled rows stay out of the home surface. */
const HOME_DELIVERED_SQL = `${deliveredPredicate("pu")} AND coalesce(trim((${heldReasonSql("pu")})), '') = ''`;

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

async function loadLatestReceipt(): Promise<{ receipt: HomeReceipt; latest: HomeReceipt[] } | null> {
  const db = getDb();
  if (!db) return null;
  const windowWhere = () => sql`
    pu.attempted_at >= now() - make_interval(days => 1)
    AND pu.status NOT IN (${sql.raw(EXCLUDED_SQL)})
    AND ${sql.raw(publicPurchaseVisible("pu"))}
    AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
  `;
  const counts = rowsOf<{ window_rows: number; window_settled: number; window_from: string | null; window_to: string | null }>(
    await db.execute(sql`
      SELECT count(*)::int AS window_rows,
             count(*) FILTER (
               WHERE pu.status = 'settled'
                 AND pu.tx_hash IS NOT NULL AND pu.tx_hash <> ''
                 AND ${sql.raw(publicPurchaseVisible("pu"))}
                 AND e.resource_key IS NOT NULL AND e.resource_key <> ''
                 AND (${sql.raw(HOME_DELIVERED_SQL)})
             )::int AS window_settled,
             to_char(min(pu.attempted_at) FILTER (WHERE ${sql.raw(publicPurchaseVisible("pu"))}) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_from,
             to_char(max(pu.attempted_at) FILTER (WHERE ${sql.raw(publicPurchaseVisible("pu"))}) AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_to
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${sql.raw(publicPurchaseVisible("pu"))}
        AND ${windowWhere()}
    `),
  );
  const count = counts[0];
  if (!count || Number(count.window_settled) < 1) return null;
  const latest = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT pu.id::text AS id,
             to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS attempted_at,
             e.resource_key,
             pu.network,
             pu.spent_units::text AS spent_units,
             pu.tx_hash,
             pu.endpoint_id::text AS endpoint_id,
             pu.http_status_paid::text AS http_status_paid,
             pu.payload_non_empty,
             (${sql.raw(asyncResultDeliveredPredicate("pu"))}) AS async_result_delivered,
             (${sql.raw(heldReasonSql("pu"))}) AS held_reason,
             pu.l2_schema,
             (${sql.raw(settlementSourceSql("pu"))}) AS settlement_source,
             (${sql.raw(confirmedUnitsSql("pu"))}) AS confirmed_units,
             ${sql.raw(l2ReadingColumnsSql("pu"))},
             CASE WHEN pu.l2_schema = 'mismatch' THEN e.declared_schema END AS l2_declared_schema
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${windowWhere()}
        AND pu.status = 'settled'
        AND pu.tx_hash IS NOT NULL AND pu.tx_hash <> ''
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND e.resource_key IS NOT NULL AND e.resource_key <> ''
        AND (${sql.raw(settlementSourceSql("pu"))}) IS DISTINCT FROM 'circle_gateway'
        AND (${sql.raw(HOME_DELIVERED_SQL)})
      ORDER BY pu.attempted_at DESC, pu.id ASC
      LIMIT 8
    `),
  );
  const window = {
    rows: Number(count.window_rows),
    settled: Number(count.window_settled),
    from: str(count.window_from),
    to: str(count.window_to),
  };
  const formatted: HomeReceipt[] = [];
  for (const row of latest) {
    const l2Schema = typeof row.l2_schema === "string" ? row.l2_schema : null;
    const l2Reading =
      l2Schema === null
        ? null
        : l2ReadingOf(
            {
              l2Schema,
              l2Detail: row.l2_detail,
              bodyHead: typeof row.l2_body_head === "string" ? row.l2_body_head : null,
              contentType: typeof row.l2_content_type === "string" ? row.l2_content_type : null,
            },
            row.l2_declared_schema ?? null,
          );
    const receipt = formatSettledReceipt(
      {
        attempted_at: str(row.attempted_at),
        resource_key: str(row.resource_key),
        network: str(row.network),
        spent_units: str(row.spent_units),
        confirmed_units: str(row.confirmed_units),
        tx_hash: str(row.tx_hash),
        http_status_paid: row.http_status_paid == null ? null : str(row.http_status_paid),
        payload_non_empty: payloadFlag(row.payload_non_empty),
        held_reason: row.held_reason == null ? null : str(row.held_reason),
        endpoint_id: str(row.endpoint_id),
        l2_schema: l2Schema,
        l2_reading: l2Reading,
        settlement_source: row.settlement_source == null ? null : str(row.settlement_source),
        id: str(row.id),
      },
      window,
    );
    if (!receipt) continue;
    formatted.push(receipt);
    if (formatted.length === 5) break;
  }
  const receipt = formatted[0];
  if (!receipt) return null;
  return { receipt, latest: formatted };
}

async function loadDecision(endpointId: string): Promise<HomeDecision | null> {
  if (!endpointId) return null;
  const loaded = await loadSellerFacts(endpointId);
  if (!loaded) return null;
  const l1 = loaded.facts.l1;
  if (![l1.n_attempts, l1.n_settled, l1.n_delivered].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const basis = l1BasisOf(loaded.facts, { l1Timeline: loaded.l1Timeline, l1NotCounted: loaded.l1NotCounted });
  return {
    method: loaded.endpoint.method ?? "",
    observatoryId: loaded.endpoint.id,
    l0: { status: loaded.facts.l0.status, observedAt: loaded.facts.l0.observed_at },
    l1: {
      attempts: l1.n_attempts,
      settled: l1.n_settled,
      delivered: l1.n_delivered,
      windowDays: basis.window_days,
    },
    l2: ledgerL2Word(loaded.facts.l2.status),
  };
}

/** Uncached read. A thrown decision read propagates, so the cache below does not store it. */
export async function readHomeExample(): Promise<HomeExample | null> {
  const loaded = await loadLatestReceipt();
  if (!loaded) return null;
  const decision = await loadDecision(loaded.receipt.endpointId);
  return { receipt: loaded.receipt, decision, latest: loaded.latest };
}

const readHomeExampleCached = unstable_cache(async () => ({ example: await readHomeExample(), readAt: Date.now() }), ["home:example:v4"], {
  revalidate: PUBLIC_READ_REVALIDATE,
  tags: ["observatory"],
});

/** Same window as the other public HTML reads. A thrown read is not cached. This catch turns it into null. */
export async function getHomeExampleCached(): Promise<HomeExample | null> {
  try {
    const { example, readAt } = await readHomeExampleCached();
    // While refreshes keep failing the cache hands out its last good row, and "latest" stops being true.
    return Date.now() - readAt <= HOME_FIRST_ANSWER_MAX_AGE_MS ? example : null;
  } catch (error) {
    logServerErrorSafe("home_example_decision", error);
    return null;
  }
}
