/**
 * M3 鮮度: coverage7d が「7 日以内に測ったか」なら、ここは「最後の測定からどれだけ経ったか」。
 * 読み取りは getCoverageShare と同じ 5 分 Data Cache（cached-reads.ts）に載せる。
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { operatorExclusionPredicate } from "./operator-sql";
import { notSellerRetestRequestSourceSql } from "./seller-retest-requests";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { PAID_ATTEMPT_STATUSES } from "./reader";

export const MEASUREMENT_AGE_DEFINITION =
  "L0 counts active catalog endpoints by time since the latest L0 probe on each record, using the same active population as coverage7d. Operator endpoints and endpoints with source seller_retest_request, vet402_evm_lane, vet402_keeta_lane, or vet402_delivery_ledger are left out of the population. Buckets are mutually exclusive: within24h (latest probe within 24 hours), within7d (after 24 hours up to 7 days), within30d (after 7 days up to 30 days), older (more than 30 days), and never (no probe on record). p50Hours and p90Hours are over endpoints with at least one probe, in hours since that latest probe. L1 groups paid purchase rows by resource_key where at least one row has a paid attempt status in the state API sense. p50Days and p90Days are days since the latest such attempt per key. purchasedWithin30d counts keys whose latest attempt is within 30 days. Percentiles are nearest-rank, so each one is an observed value.";

export type L0MeasurementAge = {
  /** Same active denominator as coverage7d.activeEndpoints. */
  activeEndpoints: number;
  within24h: number;
  within7d: number;
  within30d: number;
  older: number;
  never: number;
  p50Hours: number | null;
  p90Hours: number | null;
};

export type L1MeasurementAge = {
  resourceKeysWithPurchase: number;
  purchasedWithin30d: number;
  p50Days: number | null;
  p90Days: number | null;
};

export type MeasurementAge = {
  retrievedAt: string;
  l0: L0MeasurementAge;
  l1: L1MeasurementAge;
};

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** 公開の 1 桁丸め（時間・日）。 */
export function roundAge1(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

export type L0FreshnessBucket = "within24h" | "within7d" | "within30d" | "older" | "never";

/**
 * 最後の L0 点検からの経過で、排他的な 1 バケットを返す。
 * within24h は `last > now - 24h`（ちょうど 24 時間前は within7d 側）。
 */
export function l0FreshnessBucket(lastProbedAt: Date | null, now: Date): L0FreshnessBucket {
  if (lastProbedAt === null) return "never";
  const ageMs = now.getTime() - lastProbedAt.getTime();
  // Same open bounds as the SQL CASE (`> now() - interval …`).
  if (ageMs < 24 * MS_PER_HOUR) return "within24h";
  if (ageMs < 7 * MS_PER_DAY) return "within7d";
  if (ageMs < 30 * MS_PER_DAY) return "within30d";
  return "older";
}

export function ageHoursSince(lastAt: Date, now: Date): number {
  return (now.getTime() - lastAt.getTime()) / MS_PER_HOUR;
}

export function ageDaysSince(lastAt: Date, now: Date): number {
  return (now.getTime() - lastAt.getTime()) / MS_PER_DAY;
}

/** presign 系列と同じ nearest-rank（入力はソート済みであること）。 */
export function percentileNearestRank(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export type L0BucketCounts = Omit<L0MeasurementAge, "activeEndpoints" | "p50Hours" | "p90Hours">;

/** 単体試験用: 各 active の最終点検時刻からバケットと分位点を純粋に数える。 */
export function summarizeL0MeasurementAges(
  lastProbedAts: readonly (Date | null)[],
  now: Date,
): { buckets: L0BucketCounts; p50Hours: number | null; p90Hours: number | null } {
  const buckets: L0BucketCounts = { within24h: 0, within7d: 0, within30d: 0, older: 0, never: 0 };
  const hours: number[] = [];
  for (const at of lastProbedAts) {
    const bucket = l0FreshnessBucket(at, now);
    buckets[bucket]++;
    if (at !== null) hours.push(ageHoursSince(at, now));
  }
  hours.sort((a, b) => a - b);
  return {
    buckets,
    p50Hours: roundAge1(percentileNearestRank(hours, 50)),
    p90Hours: roundAge1(percentileNearestRank(hours, 90)),
  };
}

function emptyMeasurementAge(retrievedAt: string): MeasurementAge {
  return {
    retrievedAt,
    l0: {
      activeEndpoints: 0,
      within24h: 0,
      within7d: 0,
      within30d: 0,
      older: 0,
      never: 0,
      p50Hours: null,
      p90Hours: null,
    },
    l1: { resourceKeysWithPurchase: 0, purchasedWithin30d: 0, p50Days: null, p90Days: null },
  };
}

function paidStatusesSql() {
  return sql.join(
    PAID_ATTEMPT_STATUSES.map((st) => sql`${st}`),
    sql`, `,
  );
}

export async function getMeasurementAge(): Promise<MeasurementAge> {
  const retrievedAt = new Date().toISOString();
  const db = getDb();
  if (!db) return emptyMeasurementAge(retrievedAt);

  const population = sql`WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()} AND e.status = 'active'`;

  try {
    const [l0Raw, l1Raw] = await Promise.all([
      db.execute(sql`
        WITH active_eps AS (
          SELECT lp.last_probed_at
          FROM x402_endpoints e
          LEFT JOIN LATERAL (
            SELECT max(p.probed_at) AS last_probed_at
            FROM x402_l0_probes p
            WHERE p.endpoint_id = e.id
          ) lp ON true
          ${population}
        ),
        ages AS (
          SELECT
            last_probed_at,
            CASE
              WHEN last_probed_at IS NULL THEN 'never'
              WHEN last_probed_at > now() - interval '24 hours' THEN 'within24h'
              WHEN last_probed_at > now() - interval '7 days' THEN 'within7d'
              WHEN last_probed_at > now() - interval '30 days' THEN 'within30d'
              ELSE 'older'
            END AS bucket,
            EXTRACT(EPOCH FROM (now() - last_probed_at)) / 3600.0 AS age_hours
          FROM active_eps
        )
        SELECT
          count(*)::int AS active_endpoints,
          count(*) FILTER (WHERE bucket = 'within24h')::int AS within24h,
          count(*) FILTER (WHERE bucket = 'within7d')::int AS within7d,
          count(*) FILTER (WHERE bucket = 'within30d')::int AS within30d,
          count(*) FILTER (WHERE bucket = 'older')::int AS older,
          count(*) FILTER (WHERE bucket = 'never')::int AS never,
          percentile_disc(0.5) WITHIN GROUP (ORDER BY age_hours)
            FILTER (WHERE last_probed_at IS NOT NULL) AS p50_hours,
          percentile_disc(0.9) WITHIN GROUP (ORDER BY age_hours)
            FILTER (WHERE last_probed_at IS NOT NULL) AS p90_hours
        FROM ages
      `),
      db.execute(sql`
        WITH keys AS (
          SELECT e.resource_key, max(pu.attempted_at) AS last_at
          FROM x402_l1_purchases pu
          JOIN x402_endpoints e ON e.id = pu.endpoint_id
          WHERE pu.status IN (${paidStatusesSql()})
            AND ${sql.raw(publicPurchaseVisible("pu"))}
            AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
          GROUP BY e.resource_key
        )
        SELECT
          count(*)::int AS resource_keys,
          count(*) FILTER (WHERE last_at > now() - interval '30 days')::int AS purchased_within30d,
          percentile_disc(0.5) WITHIN GROUP (
            ORDER BY EXTRACT(EPOCH FROM (now() - last_at)) / 86400.0
          ) AS p50_days,
          percentile_disc(0.9) WITHIN GROUP (
            ORDER BY EXTRACT(EPOCH FROM (now() - last_at)) / 86400.0
          ) AS p90_days
        FROM keys
      `),
    ]);

    const l0Rows = (Array.isArray(l0Raw) ? l0Raw : (l0Raw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];
    const l1Rows = (Array.isArray(l1Raw) ? l1Raw : (l1Raw as { rows?: unknown[] }).rows ?? []) as Record<
      string,
      unknown
    >[];
    const l0 = l0Rows[0] ?? {};
    const l1 = l1Rows[0] ?? {};

    const numOrNull = (v: unknown) => {
      if (v === null || v === undefined) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    return {
      retrievedAt,
      l0: {
        activeEndpoints: Number(l0.active_endpoints ?? 0),
        within24h: Number(l0.within24h ?? 0),
        within7d: Number(l0.within7d ?? 0),
        within30d: Number(l0.within30d ?? 0),
        older: Number(l0.older ?? 0),
        never: Number(l0.never ?? 0),
        p50Hours: roundAge1(numOrNull(l0.p50_hours)),
        p90Hours: roundAge1(numOrNull(l0.p90_hours)),
      },
      l1: {
        resourceKeysWithPurchase: Number(l1.resource_keys ?? 0),
        purchasedWithin30d: Number(l1.purchased_within30d ?? 0),
        p50Days: roundAge1(numOrNull(l1.p50_days)),
        p90Days: roundAge1(numOrNull(l1.p90_days)),
      },
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return emptyMeasurementAge(retrievedAt);
    throw error;
  }
}