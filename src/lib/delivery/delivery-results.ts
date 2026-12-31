// ============================================================
// GET /api/v1/delivery/results.json と /delivery/results の読み（2026-12-31）。
//
// 母集団・届いた判定は observatory state と sellers-feed と同じ（publicPurchaseVisible・
// notDeliveryLedgerPurchaseSql・PAID_ATTEMPT_STATUSES・deliveredPredicate・settledResultUnseen）。
// 率は deliveredRates の deliveredOfAttemptsPct（pct1・小数 1 桁）と同じ分母。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { deliveredRates, L1_DELIVERED_SHARE_FORMULA } from "@/lib/observatory/delivered-rates";
import { deliveredPredicate, inconclusivePredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import {
  l1PublicAggregateStatusInClause,
  notDeliveryLedgerPurchaseSql,
} from "@/lib/observatory/l1-public-aggregate";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { censusHostSql } from "@/lib/observatory/retest-sellers-sql";
import { chainLabel, toCaip2 } from "@/lib/observatory/chains";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { SITE_URL } from "@/lib/site-url";

import {
  DELIVERY_RESULTS_BELOW_THRESHOLD_NOTE,
  DELIVERY_RESULTS_LEAD,
  DELIVERY_RESULTS_TITLE,
  DELIVERY_RESULTS_UNREAD,
  DELIVERY_RESULTS_NOT_NAMED_REASON,
} from "./delivery-results-copy";
import { FIND_MIN_DELIVERED_RATE } from "@/lib/find/rank";
import { deliveryResultsPeriod, type DeliveryResultsPeriod } from "./delivery-results-window";
import {
  DELIVERY_RESULTS_LATENCY_MS_NOTE,
  l2SchemaComparedSql,
  medianLatencyMs,
} from "./delivery-results-metrics";

export const DELIVERY_RESULTS_MIN_HOST_ATTEMPTS = 20;

/**
 * 名前を出す下限（%）。/api/v1/find が候補に残す下限と同じ値を使う。
 * これより低い店は、vet402 の側の条件（鍵が要る・入力が違う等）が原因かを確かめ終えていないので、数だけ出す。
 */
export const DELIVERY_RESULTS_NAMED_MIN_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

function hostRecordUrl(host: string): string {
  return `${SITE_URL}/sellers/${encodeURIComponent(host)}`;
}

export type DeliveryResultsHostRow = {
  host: string;
  paid_attempts: number;
  /** 答えを見られなかった購入。率の分母から除く。 */
  result_unseen: number;
  delivered: number;
  delivery_rate_pct: number | null;
  chains: string[];
  record_url: string;
  paid_latency_median_ms: number | null;
  paid_latency_sample_count: number;
  l2_schema_match_count: number;
  l2_schema_compared_count: number;
  last_purchase_at: string | null;
};

export { DELIVERY_RESULTS_LATENCY_MS_NOTE };

export type DeliveryResultsPayload = {
  lead: string;
  retrieved_at: string;
  rate_formula: typeof L1_DELIVERED_SHARE_FORMULA;
  period_start: string;
  period_end: string;
  paid_attempts: number;
  result_unseen: number;
  delivered: number;
  delivery_rate_pct: number | null;
  seller_host_count: number;
  hosts: DeliveryResultsHostRow[];
  hosts_below_threshold: {
    host_count: number;
    paid_attempts: number;
    delivered: number;
  };
  named_min_rate_pct: number;
  hosts_below_named_rate: { host_count: number; paid_attempts: number; delivered: number };
  hosts_not_named_reason: string;
  below_threshold_note: string;
};

/** 公開の JSON にだけ足す欄。使う人が、出典つきで再配布してよいと読めるようにする（2026-12-31）。 */
export const DELIVERY_RESULTS_LICENSE = {
  license: "CC-BY-4.0",
  license_url: "https://creativecommons.org/licenses/by/4.0/",
  cite: "vet402, https://vet402.com/delivery/results",
} as const;

export type DeliveryResults = DeliveryResultsPayload & { period: DeliveryResultsPeriod };

type Db = NonNullable<ReturnType<typeof getDb>>;

type RawHost = {
  host: string;
  paid_attempts: number;
  delivered: number;
  result_unseen: number;
  inconclusive: number;
  awaiting_reread: number;
  chains: string[] | null;
  paid_latency_median_ms: number | null;
  paid_latency_sample_count: number;
  l2_schema_match_count: number;
  l2_schema_compared_count: number;
  last_purchase_at: string | null;
};

type RawOverall = {
  paid_attempts: number;
  delivered: number;
  result_unseen: number;
  inconclusive: number;
  awaiting_reread: number;
  seller_host_count: number;
  hosts_below: number;
  below_paid: number;
  below_delivered: number;
};

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function int(v: unknown): number {
  return Number(v ?? 0);
}

function canonicalChains(raw: string[] | null): string[] {
  if (!raw?.length) return [];
  const out = new Set<string>();
  for (const c of raw) {
    const n = toCaip2(c) ?? c;
    if (n) out.add(n);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

function hostDeliveryRatePct(row: Pick<RawHost, "paid_attempts" | "delivered" | "result_unseen" | "inconclusive" | "awaiting_reread">): number | null {
  return deliveredRates({
    attempts: row.paid_attempts,
    delivered: row.delivered,
    inconclusive: row.inconclusive,
    awaitingReread: row.awaiting_reread,
    settledResultUnseen: row.result_unseen,
  }).deliveredOfAttemptsPct;
}

function compareHosts(a: DeliveryResultsHostRow, b: DeliveryResultsHostRow): number {
  const ar = a.delivery_rate_pct ?? -1;
  const br = b.delivery_rate_pct ?? -1;
  if (br !== ar) return br - ar;
  if (b.paid_attempts !== a.paid_attempts) return b.paid_attempts - a.paid_attempts;
  return a.host.localeCompare(b.host);
}

export function deliveryResultsWindowClause(period: DeliveryResultsPeriod, alias = "pu"): string {
  return `${alias}.attempted_at >= '${period.periodStart}'::timestamptz AND ${alias}.attempted_at < '${period.periodEnd}'::timestamptz`;
}

/** 試験が期間述語を固定するための SQL 断片。 */
export function deliveryResultsHostAggregateSql(period: DeliveryResultsPeriod): SQL {
  const pu = "pu";
  const dp = deliveredPredicate(pu);
  const ip = inconclusivePredicate(pu);
  const rup = settledResultUnseenPredicate(pu);
  const statusIn = l1PublicAggregateStatusInClause();
  const window = deliveryResultsWindowClause(period, pu);
  const l2Compared = l2SchemaComparedSql(pu);
  return sql`
    SELECT ${censusHostSql(sql`e.resource_key`)} AS host,
           count(*)::int AS paid_attempts,
           count(*) FILTER (WHERE ${sql.raw(dp)})::int AS delivered,
           count(*) FILTER (WHERE ${sql.raw(rup)})::int AS result_unseen,
           count(*) FILTER (WHERE ${sql.raw(ip)})::int AS inconclusive,
           count(*) FILTER (WHERE ${sql.raw(`${pu}.status`)} = 'settle_claimed')::int AS awaiting_reread,
           array_agg(DISTINCT ${sql.raw(`${pu}.network`)}) FILTER (WHERE ${sql.raw(`${pu}.network`)} IS NOT NULL) AS chains,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${sql.raw(`${pu}.latency_ms`)})
              FILTER (WHERE ${sql.raw(`${pu}.status`)} = 'settled' AND ${sql.raw(`${pu}.latency_ms`)} IS NOT NULL)) AS paid_latency_median_ms,
           count(*) FILTER (WHERE ${sql.raw(`${pu}.status`)} = 'settled' AND ${sql.raw(`${pu}.latency_ms`)} IS NOT NULL)::int AS paid_latency_sample_count,
           count(*) FILTER (WHERE ${sql.raw(`${pu}.l2_schema`)} = 'match')::int AS l2_schema_match_count,
           count(*) FILTER (WHERE ${sql.raw(l2Compared)})::int AS l2_schema_compared_count,
           max(${sql.raw(`${pu}.attempted_at`)})::text AS last_purchase_at
    FROM x402_l1_purchases AS ${sql.raw(pu)}
    INNER JOIN x402_endpoints e ON e.id = ${sql.raw(`${pu}.endpoint_id`)}
    WHERE ${sql.raw(publicPurchaseVisible(pu))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql(pu))}
      AND ${sql.raw(`${pu}.status`)} IN (${sql.raw(statusIn)})
      AND ${sql.raw(window)}
    GROUP BY 1
  `;
}

function buildHosts(raw: RawHost[]): { listed: DeliveryResultsHostRow[]; notNamed: DeliveryResultsPayload["hosts_below_named_rate"] } {
  const notNamed = { host_count: 0, paid_attempts: 0, delivered: 0 };
  const listed: DeliveryResultsHostRow[] = [];
  for (const r of raw) {
    if (r.paid_attempts < DELIVERY_RESULTS_MIN_HOST_ATTEMPTS) continue;
    // 丸めた % でなく整数で比べる（79.96% を 80.0% として名前を出さない）。
    // 分母は表の率と同じ（答えを見られなかった購入を除く）。
    const judged = Math.max(0, r.paid_attempts - r.result_unseen);
    if (judged === 0 || r.delivered * 100 < DELIVERY_RESULTS_NAMED_MIN_PCT * judged) {
      notNamed.host_count++;
      notNamed.paid_attempts += r.paid_attempts;
      notNamed.delivered += r.delivered;
      continue;
    }
    listed.push({
      host: r.host,
      paid_attempts: r.paid_attempts,
      result_unseen: r.result_unseen,
      delivered: r.delivered,
      delivery_rate_pct: hostDeliveryRatePct(r),
      chains: canonicalChains(r.chains),
      record_url: hostRecordUrl(r.host),
      paid_latency_median_ms: r.paid_latency_median_ms,
      paid_latency_sample_count: r.paid_latency_sample_count,
      l2_schema_match_count: r.l2_schema_match_count,
      l2_schema_compared_count: r.l2_schema_compared_count,
      last_purchase_at: r.last_purchase_at,
    });
  }
  listed.sort(compareHosts);
  return { listed, notNamed };
}

export function buildDeliveryResults(
  overall: RawOverall,
  hostRows: RawHost[],
  retrievedAt: string,
  period: DeliveryResultsPeriod,
): DeliveryResults {
  const rates = deliveredRates({
    attempts: overall.paid_attempts,
    delivered: overall.delivered,
    inconclusive: overall.inconclusive,
    awaitingReread: overall.awaiting_reread,
    settledResultUnseen: overall.result_unseen,
  });
  const { listed, notNamed } = buildHosts(hostRows);
  const payload: DeliveryResults = {
    lead: DELIVERY_RESULTS_LEAD,
    retrieved_at: retrievedAt,
    rate_formula: L1_DELIVERED_SHARE_FORMULA,
    period_start: period.periodStart,
    period_end: period.periodEnd,
    paid_attempts: overall.paid_attempts,
    result_unseen: overall.result_unseen,
    delivered: overall.delivered,
    delivery_rate_pct: rates.deliveredOfAttemptsPct,
    seller_host_count: overall.seller_host_count,
    hosts: listed,
    hosts_below_threshold: {
      host_count: overall.hosts_below,
      paid_attempts: overall.below_paid,
      delivered: overall.below_delivered,
    },
    named_min_rate_pct: DELIVERY_RESULTS_NAMED_MIN_PCT,
    hosts_below_named_rate: notNamed,
    hosts_not_named_reason: DELIVERY_RESULTS_NOT_NAMED_REASON,
    below_threshold_note: DELIVERY_RESULTS_BELOW_THRESHOLD_NOTE,
    period,
  };
  return payload;
}

export async function readDeliveryResults(db: Db | null = getDb(), now: Date = new Date()): Promise<DeliveryResults> {
  if (!db) throw new Error("database not configured");
  const period = deliveryResultsPeriod(now);
  const retrievedAt = toIsoUtc(now);
  if (retrievedAt === null) throw new Error("delivery-results: invalid retrievedAt");

  const hostRaw = await db.execute(deliveryResultsHostAggregateSql(period));
  const hostRows = rowsOf(hostRaw).map((r) => ({
    host: String(r.host),
    paid_attempts: int(r.paid_attempts),
    delivered: int(r.delivered),
    result_unseen: int(r.result_unseen),
    inconclusive: int(r.inconclusive),
    awaiting_reread: int(r.awaiting_reread),
    chains: (r.chains as string[] | null) ?? null,
    paid_latency_median_ms: medianLatencyMs(r.paid_latency_median_ms),
    paid_latency_sample_count: int(r.paid_latency_sample_count),
    l2_schema_match_count: int(r.l2_schema_match_count),
    l2_schema_compared_count: int(r.l2_schema_compared_count),
    last_purchase_at: toIsoUtc(r.last_purchase_at as string | null),
  }));

  let paid_attempts = 0;
  let delivered = 0;
  let result_unseen = 0;
  let inconclusive = 0;
  let awaiting_reread = 0;
  let hosts_below = 0;
  let below_paid = 0;
  let below_delivered = 0;
  for (const h of hostRows) {
    paid_attempts += h.paid_attempts;
    delivered += h.delivered;
    result_unseen += h.result_unseen;
    inconclusive += h.inconclusive;
    awaiting_reread += h.awaiting_reread;
    if (h.paid_attempts < DELIVERY_RESULTS_MIN_HOST_ATTEMPTS) {
      hosts_below++;
      below_paid += h.paid_attempts;
      below_delivered += h.delivered;
    }
  }

  const overall: RawOverall = {
    paid_attempts,
    delivered,
    result_unseen,
    inconclusive,
    awaiting_reread,
    seller_host_count: hostRows.length,
    hosts_below,
    below_paid,
    below_delivered,
  };

  return buildDeliveryResults(overall, hostRows, retrievedAt, period);
}

/** 頁・Markdown・試験用。JSON ルートは period を落とした形でもよいが、頁では period を使う。 */
export function deliveryResultsApiBody(data: DeliveryResults): DeliveryResultsPayload & typeof DELIVERY_RESULTS_LICENSE {
  const { period: _p, ...body } = data;
  return { ...body, ...DELIVERY_RESULTS_LICENSE };
}

export function formatDeliveryRatePct(n: number | null): string {
  return n === null ? "-" : `${n.toFixed(1)}%`;
}

/** 頁と md に出す期間。終わりの月曜は含まないので、前日までと書く。 */
export function deliveryResultsPeriodText(data: Pick<DeliveryResultsPayload, "period_start" | "period_end">): string {
  const last = new Date(Date.parse(data.period_end) - 86_400_000).toISOString().slice(0, 10);
  return `${data.period_start.slice(0, 10)} to ${last} (UTC days, both included)`;
}

export function deliveryResultsRateNote(unseen: number): string {
  return `Rate is delivered divided by paid attempts, leaving out purchases whose answer vet402 could not see: ${unseen.toLocaleString("en-US")} in this period.`;
}

export function chainNames(chains: readonly string[]): string {
  return chains.map((c) => chainLabel(c)).join(", ");
}

export function renderDeliveryResultsMarkdown(data: DeliveryResults | null): string {
  if (!data) {
    return `# ${DELIVERY_RESULTS_TITLE}\n\n${DELIVERY_RESULTS_UNREAD}\n`;
  }
  const lines = [
    `# ${DELIVERY_RESULTS_TITLE}`,
    "",
    data.lead,
    "",
    `Period: ${deliveryResultsPeriodText(data)}. Read at ${data.retrieved_at}.`,
    "",
    "## Overall",
    "",
    `| Paid attempts | Delivered | Rate | Seller hosts |`,
    `| ---: | ---: | ---: | ---: |`,
    `| ${data.paid_attempts} | ${data.delivered} | ${formatDeliveryRatePct(data.delivery_rate_pct)} | ${data.seller_host_count} |`,
    "",
    deliveryResultsRateNote(data.result_unseen),
    "",
    DELIVERY_RESULTS_LATENCY_MS_NOTE,
    "",
    `## Hosts (${DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts, content came back in ${DELIVERY_RESULTS_NAMED_MIN_PCT}% or more)`,
    "",
    `| Host | Paid attempts | Delivered | Rate | Median latency (ms) | Latency samples | L2 match | L2 compared | Last purchase | Chains | Record |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |`,
  ];
  for (const h of data.hosts) {
    const lat = h.paid_latency_median_ms === null ? "-" : String(h.paid_latency_median_ms);
    const lastPurch = h.last_purchase_at ?? "-";
    lines.push(
      `| ${h.host} | ${h.paid_attempts} | ${h.delivered} | ${formatDeliveryRatePct(h.delivery_rate_pct)} | ${lat} | ${h.paid_latency_sample_count} | ${h.l2_schema_match_count} | ${h.l2_schema_compared_count} | ${lastPurch} | ${chainNames(h.chains)} | ${h.record_url} |`,
    );
  }
  lines.push(
    "",
    `Hosts with fewer than ${DELIVERY_RESULTS_MIN_HOST_ATTEMPTS} paid attempts: ${data.hosts_below_threshold.host_count}. Their paid attempts: ${data.hosts_below_threshold.paid_attempts}, delivered: ${data.hosts_below_threshold.delivered}.`,
    data.below_threshold_note,
    "",
    `Hosts with ${DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts and a rate under ${data.named_min_rate_pct}%, counted here without names: ${data.hosts_below_named_rate.host_count}. Their paid attempts: ${data.hosts_below_named_rate.paid_attempts}, delivered: ${data.hosts_below_named_rate.delivered}. ${data.hosts_not_named_reason}`,
    "",
    `Check one URL before paying: ${SITE_URL}/api/v1/check?url=`,
    "",
  );
  return lines.join("\n");
}

export { deliveredPredicate, publicPurchaseVisible, notDeliveryLedgerPurchaseSql };