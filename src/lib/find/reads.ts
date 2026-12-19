// ============================================================
// Find API — one SQL read per use word (2026-11-16 U1, 2026-12-12.1).
// Aggregates paid attempts first, filters by delivered rate, joins active
// listings that match the term, orders by Wilson lower bound, then LIMIT.
// MCP find_x402_sellers reuses readFindAlternatives and rankFindAlternatives; untested rows use readFindUntested.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";

export type Db = NonNullable<ReturnType<typeof getDb>>;

/** 呼び出し側が持っているときだけ。公開の購入行からは復元しない。 */
export type PaidRequestShape = {
  method?: string | null;
  query?: Record<string, string | number | boolean> | null;
  body?: unknown;
};

export type FindListing = {
  observatoryId: string;
  resourceKey: string;
  url: string;
  description: string | null;
  priceAmount: string | null;
  /** x402_endpoints.pay_to when present (registry match for protect_supported). */
  payTo?: string | null;
  /** Operator-assigned capability tags. Path segments and descriptions are not used. */
  capabilityTags?: readonly string[] | null;
  network: string | null;
  /** x402_endpoints.method。無い行は null。 */
  method?: string | null;
  /** extensions.bazaar.info.input、またはその input オブジェクト。公開 SQL は持たない。 */
  bazaarInput?: unknown;
  /** vet402 が実際に買ったときの要求。あればカタログの見本より先に使う。 */
  paidRequest?: PaidRequestShape | null;
  delivered30d: number;
  paidAttempts30d: number;
  /**
   * paid のうち settled の 202 Accepted（取りに行って届いていない）・HTTP なし（結果未確認・settledResultUnseenPredicate）。
   * 足切り・順位（Wilson 下限）・返す delivered_rate_pct の分母から外す（rank.ts findJudgedAttempts・FIND_RATE_FORMULA
   * v1.1-wilson95）。返す paid_attempts_30d は署名した試行のまま、この数は result_unseen_30d で別に返す。
   * 無い（試験の行など）ときは 0 として扱う。
   */
  resultUnseen30d?: number;
  lastAttemptAt: string | null;
};

export type FindAlternativesOpts = {
  limit: number;
  minDeliveredPct: number;
  windowDays: number;
};

const ISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);
const DELIVERED = sql.raw(deliveredPredicate("pu"));
// 2026-12-08.1（R3-4）: 足切りと順位の分母から、settled の 202 Accepted・HTTP なし（vet402 が結果を見届けていない）を外す
// （FIND_RATE_FORMULA v1.1-wilson95）。返す paid_attempts_30d は署名した試行のまま、result_unseen_30d を別に返す。
const RESULT_UNSEEN = sql.raw(settledResultUnseenPredicate("pu"));
const WILSON_Z_SQL = sql.raw("1.96::float8");
const WILSON_Z2_SQL = sql.raw("(1.96::float8 * 1.96::float8)");

const PAID_LIST = sql.join(
  PAID_ATTEMPT_STATUSES.map((s) => sql`${s}::text`),
  sql`, `,
);

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

export function findAlternativesSql(like: string, opts: FindAlternativesOpts) {
  const { limit, minDeliveredPct, windowDays } = opts;
  return sql`
    WITH l1 AS (
      SELECT pu.endpoint_id,
             count(*)::int AS paid_attempts_30d,
             count(*) FILTER (WHERE ${DELIVERED})::int AS delivered_30d,
             count(*) FILTER (WHERE ${RESULT_UNSEEN})::int AS result_unseen_30d,
             count(*) FILTER (WHERE NOT ${RESULT_UNSEEN})::int AS judged_30d,
             max(pu.attempted_at) FILTER (WHERE ${sql.raw(publicPurchaseVisible("pu"))}) AS last_attempt_at
      FROM x402_l1_purchases pu
      WHERE pu.attempted_at > now() - (${windowDays}::int * interval '1 day')
        AND pu.status IN (${PAID_LIST})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      GROUP BY pu.endpoint_id
      HAVING count(*) >= 1
        AND count(*) FILTER (WHERE ${DELIVERED}) * 100 >= ${minDeliveredPct}::int * count(*) FILTER (WHERE NOT ${RESULT_UNSEEN})
        AND (${minDeliveredPct}::int <= 0 OR count(*) FILTER (WHERE NOT ${RESULT_UNSEEN}) > 0)
    ),
    ranked AS (
      SELECT e.id,
             e.resource_key,
             e.resource_url,
             left(e.description, 2000) AS description,
             e.price_amount,
             e.pay_to,
             e.network,
             e.method,
             l1.delivered_30d,
             l1.paid_attempts_30d,
             l1.result_unseen_30d,
             l1.last_attempt_at,
             -- 分母は judged_30d（署名した試行 − 結果未確認）。rank.ts findJudgedAttempts と同じ。
             CASE WHEN l1.judged_30d > 0 THEN
               (
                 (l1.delivered_30d::float8 / l1.judged_30d::float8)
                 + ${WILSON_Z2_SQL} / (2 * l1.judged_30d::float8)
                 - ${WILSON_Z_SQL} * sqrt(GREATEST(0::float8,
                   ((l1.delivered_30d::float8 / l1.judged_30d::float8)
                     * (1::float8 - l1.delivered_30d::float8 / l1.judged_30d::float8)
                     + ${WILSON_Z2_SQL} / (4 * l1.judged_30d::float8))
                   / l1.judged_30d::float8
                 ))
               ) / (1::float8 + ${WILSON_Z2_SQL} / l1.judged_30d::float8)
             ELSE 0::float8 END AS wilson_lb
      FROM l1
      JOIN x402_endpoints e ON e.id = l1.endpoint_id
      WHERE e.status = 'active'::text
        AND (e.resource_key ILIKE ${like}::text OR e.description ILIKE ${like}::text)
    )
    SELECT id::text AS id,
           resource_key,
           resource_url,
           description,
           price_amount,
           pay_to,
           network,
           method,
           delivered_30d,
           paid_attempts_30d,
           result_unseen_30d,
           to_char(last_attempt_at AT TIME ZONE 'utc', ${ISO}) AS last_attempt_at
    FROM ranked
    ORDER BY wilson_lb DESC,
             delivered_30d DESC,
             last_attempt_at DESC,
             resource_key ASC
    LIMIT ${limit}::int`;
}

function toListing(r: Record<string, unknown>): FindListing {
  return {
    observatoryId: String(r.id),
    resourceKey: String(r.resource_key),
    url: String(r.resource_url),
    description: str(r.description),
    priceAmount: str(r.price_amount),
    payTo: str(r.pay_to),
    network: str(r.network),
    method: str(r.method),
    delivered30d: Number(r.delivered_30d ?? 0),
    paidAttempts30d: Number(r.paid_attempts_30d ?? 0),
    resultUnseen30d: Number(r.result_unseen_30d ?? 0),
    lastAttemptAt: str(r.last_attempt_at),
  };
}

export async function readFindAlternatives(
  db: Db,
  like: string,
  opts: FindAlternativesOpts,
): Promise<{ fetchedAt: string; listings: FindListing[] }> {
  const fetchedAt = new Date().toISOString();
  const raw = await db.execute(findAlternativesSql(like, opts));
  return { fetchedAt, listings: rowsOf(raw).map(toListing) };
}