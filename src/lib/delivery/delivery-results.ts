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
  PAID_ATTEMPT_STATUSES,
} from "@/lib/observatory/l1-public-aggregate";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { censusHostSql } from "@/lib/observatory/retest-sellers-sql";
import { toCaip2 } from "@/lib/observatory/chains";
import { pct1 } from "@/lib/util/pct";
import { toIsoUtc } from "@/lib/util/iso-utc";
import { SITE_URL } from "@/lib/site-url";

function hostRecordUrl(host: string): string {
  return `${SITE_URL}/sellers/${encodeURIComponent(host)}`;
}
import {
  DELIVERY_RESULTS_BELOW_THRESHOLD_NOTE,
  DELIVERY_RESULTS_LEAD,
  DELIVERY_RESULTS_TITLE,
  DELIVERY_RESULTS_UNREAD,
  DELIVERY_RESULTS_ZERO_DELIVERY_REASON,
} from "./delivery-results-copy";
import { deliveryResultsPeriod, type DeliveryResultsPeriod } from "./delivery-results-window";

export const DELIVERY_RESULTS_MIN_HOST_ATTEMPTS = 20;

export type DeliveryResultsHostRow = {
  host: string;
  paid_attempts: number;
  delivered: number;
  delivery_rate_pct: number | null;
  chains: string[];
  record_url: string;
};

export type DeliveryResultsPayload = {
  lead: string;
  retrieved_at: string;
  rate_formula: typeof L1_DELIVERED_SHARE_FORMULA;
  period_start: string;
  period_end: string;
  paid_attempts: number;
  delivered: number;
  delivery_rate_pct: number | null;
  seller_host_count: number;
  hosts: DeliveryResultsHostRow[];
  hosts_below_threshold: {
    host_count: number;
    paid_attempts: number;
    delivered: number;
  };
  hosts_without_delivery_not_named: number;
  hosts_without_delivery_reason: string;
  below_threshold_note: string;
};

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
  zero_delivery_hosts: number;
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
  return sql`
    SELECT ${censusHostSql(sql`e.resource_key`)} AS host,
           count(*)::int AS paid_attempts,
           count(*) FILTER (WHERE ${sql.raw(dp)})::int AS delivered,
           count(*) FILTER (WHERE ${sql.raw(rup)})::int AS result_unseen,
           count(*) FILTER (WHERE ${sql.raw(ip)})::int AS inconclusive,
           count(*) FILTER (WHERE ${sql.raw(`${pu}.status`)} = 'settle_claimed')::int AS awaiting_reread,
           array_agg(DISTINCT ${sql.raw(`${pu}.network`)}) FILTER (WHERE ${sql.raw(`${pu}.network`)} IS NOT NULL) AS chains
    FROM x402_l1_purchases AS ${sql.raw(pu)}
    INNER JOIN x402_endpoints e ON e.id = ${sql.raw(`${pu}.endpoint_id`)}
    WHERE ${sql.raw(publicPurchaseVisible(pu))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql(pu))}
      AND ${sql.raw(`${pu}.status`)} IN (${sql.raw(statusIn)})
      AND ${sql.raw(window)}
    GROUP BY 1
  `;
}

function buildHosts(raw: RawHost[]): { listed: DeliveryResultsHostRow[]; zeroNamed: number } {
  let zeroNamed = 0;
  const listed: DeliveryResultsHostRow[] = [];
  for (const r of raw) {
    const rate = hostDeliveryRatePct(r);
    if (r.paid_attempts >= DELIVERY_RESULTS_MIN_HOST_ATTEMPTS && r.delivered === 0) {
      zeroNamed++;
      continue;
    }
    if (r.paid_attempts < DELIVERY_RESULTS_MIN_HOST_ATTEMPTS) continue;
    listed.push({
      host: r.host,
      paid_attempts: r.paid_attempts,
      delivered: r.delivered,
      delivery_rate_pct: rate,
      chains: canonicalChains(r.chains),
      record_url: hostRecordUrl(r.host),
    });
  }
  listed.sort(compareHosts);
  return { listed, zeroNamed };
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
  const { listed, zeroNamed } = buildHosts(hostRows);
  const payload: DeliveryResults = {
    lead: DELIVERY_RESULTS_LEAD,
    retrieved_at: retrievedAt,
    rate_formula: L1_DELIVERED_SHARE_FORMULA,
    period_start: period.periodStart,
    period_end: period.periodEnd,
    paid_attempts: overall.paid_attempts,
    delivered: overall.delivered,
    delivery_rate_pct: rates.deliveredOfAttemptsPct,
    seller_host_count: overall.seller_host_count,
    hosts: listed,
    hosts_below_threshold: {
      host_count: overall.hosts_below,
      paid_attempts: overall.below_paid,
      delivered: overall.below_delivered,
    },
    hosts_without_delivery_not_named: zeroNamed,
    hosts_without_delivery_reason: DELIVERY_RESULTS_ZERO_DELIVERY_REASON,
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
    zero_delivery_hosts: 0,
  };

  return buildDeliveryResults(overall, hostRows, retrievedAt, period);
}

/** 頁・Markdown・試験用。JSON ルートは period を落とした形でもよいが、頁では period を使う。 */
export function deliveryResultsApiBody(data: DeliveryResults): DeliveryResultsPayload {
  const { period: _p, ...body } = data;
  return body;
}

export function formatDeliveryRatePct(n: number | null): string {
  return n === null ? "—" : `${n.toFixed(1)}%`;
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
    `Read at ${data.retrieved_at}. Window ${data.period_start} to ${data.period_end} UTC (start inclusive, end exclusive).`,
    "",
    "## Overall",
    "",
    `| Paid attempts | Delivered | Rate | Seller hosts |`,
    `| ---: | ---: | ---: | ---: |`,
    `| ${data.paid_attempts} | ${data.delivered} | ${formatDeliveryRatePct(data.delivery_rate_pct)} | ${data.seller_host_count} |`,
    "",
    `## Hosts (${DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts, named when delivery happened at least once)`,
    "",
    `| Host | Paid attempts | Delivered | Rate | Chains | Record |`,
    `| --- | ---: | ---: | ---: | --- | --- |`,
  ];
  for (const h of data.hosts) {
    lines.push(
      `| ${h.host} | ${h.paid_attempts} | ${h.delivered} | ${formatDeliveryRatePct(h.delivery_rate_pct)} | ${h.chains.join(", ")} | ${h.record_url} |`,
    );
  }
  lines.push(
    "",
    `Below threshold: ${data.hosts_below_threshold.host_count} hosts, ${data.hosts_below_threshold.paid_attempts} paid attempts, ${data.hosts_below_threshold.delivered} delivered.`,
    data.below_threshold_note,
    "",
    `Hosts with ${DELIVERY_RESULTS_MIN_HOST_ATTEMPTS}+ paid attempts and zero deliveries (not named): ${data.hosts_without_delivery_not_named}. ${data.hosts_without_delivery_reason}`,
    "",
    `Check one URL before paying: ${SITE_URL}/api/v1/check?url=`,
    "",
  );
  return lines.join("\n");
}

export { PAID_ATTEMPT_STATUSES, deliveredPredicate, publicPurchaseVisible, notDeliveryLedgerPurchaseSql, pct1 };