// ============================================================
// Find API — one SQL read per use word (2026-11-16 U1, 2026-12-12.1).
// Aggregates paid attempts first, filters by delivered rate, joins active
// listings that match the term, orders by Wilson lower bound, then LIMIT.
// MCP find_x402_sellers reuses readFindAlternatives and rankFindAlternatives; untested rows use readFindUntested.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { FX_PAIR_URL } from "@/lib/find/fx-pair";
import { deliveredPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import { withFilledDescriptions } from "@/lib/discovery-api/description-fill";
import { protectRankingBlendEnabled } from "@/lib/protect/config";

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
  /** x402_endpoints.price_asset。額の桁と、ドル建てかを決める。 */
  priceAsset: string | null;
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

export type FindAlternativesReadContext = {
  /** Override the delivery window (days). Free find uses 90 only after an empty 30-day pool. */
  windowDays?: number;
  /** When true and the tag table is missing, read fails instead of omitting tags from SQL. */
  requireCapabilityTagsTable?: boolean;
  /** When true, SQL reads operator tags even if the tag table is not required for filtering. */
  includeCapabilityTags?: boolean;
  /** When true, SQL reads a larger listing pool before JS discovery filters (P1-4). */
  discoveryFilterActive?: boolean;
  /** protect_supported with the Protect terms on record: reads PAY_WITH_POOL_SIZE rows per use word. */
  termsFilterActive?: boolean;
  /** When true (pay_network and pay_asset, or max_usd, sent), SQL reads PAY_WITH_POOL_SIZE rows per use word. */
  payWithActive?: boolean;
  /** A listed use: match this expression on the path instead of the like word (topics.ts pathRegexOfUse). Reads PAY_WITH_POOL_SIZE rows. */
  pathRegex?: string;
  /** With pathRegex: also read listings whose URL query names a currency pair (fx-pair.ts). */
  fxPairInUrl?: true;
};

export class CapabilityTagsTableMissingError extends Error {
  readonly code = "capability_tags_unavailable" as const;
  constructor() {
    super("x402_endpoint_capability_tags is not available");
    this.name = "CapabilityTagsTableMissingError";
  }
}

export type FindAlternativesOpts = {
  limit: number;
  minDeliveredPct: number;
  windowDays: number;
} & FindAlternativesReadContext;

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

/** Operator tags from P2-2 x402_endpoint_capability_tags.use_bucket. Path and description are not used. */
export function capabilityTagsFromSql(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item !== "");
  }
  if (typeof value === "string" && value.startsWith("{") && value.endsWith("}")) {
    const inner = value.slice(1, -1).trim();
    if (inner === "") return [];
    return inner
      .split(",")
      .map((part) => part.replace(/^"(.*)"$/, "$1").trim())
      .filter((part) => part.length > 0);
  }
  return [];
}

export function isMissingCapabilityTagsTable(error: unknown): boolean {
  let current: unknown = error;
  for (let i = 0; i < 5 && current && typeof current === "object"; i++) {
    const rec = current as { code?: unknown; cause?: unknown; message?: unknown };
    const message = typeof rec.message === "string" ? rec.message : "";
    if (rec.code === "42P01" && message.includes("x402_endpoint_capability_tags")) return true;
    if (message.includes("x402_endpoint_capability_tags") && /does not exist/i.test(message)) return true;
    current = rec.cause;
  }
  return false;
}

const CAPABILITY_TAGS_SELECT = sql.raw(`COALESCE((
             SELECT array_agg(t.use_bucket ORDER BY t.use_bucket)
             FROM x402_endpoint_capability_tags t
             WHERE t.endpoint_id = ranked.id
           ), '{}'::text[]) AS capability_tags`);

/** 用途の名指しの読み。為替だけは、道に語が無く query に通貨の組がある掲載も読む。 */
export const listedUseSql = (pathRegex: string, fxPairInUrl?: true) =>
  fxPairInUrl ? sql`(e.resource_key ~* ${pathRegex}::text OR e.resource_url ~* ${FX_PAIR_URL}::text)` : sql`e.resource_key ~* ${pathRegex}::text`;

export function findAlternativesSql(
  like: string,
  opts: FindAlternativesOpts,
  includeCapabilityTags = true,
) {
  const { limit, minDeliveredPct, windowDays, pathRegex } = opts;
  const matches = pathRegex
    ? listedUseSql(pathRegex, opts.fxPairInUrl)
    : sql`(e.resource_key ILIKE ${like}::text OR e.description ILIKE ${like}::text)`;
  const tagsSelect = includeCapabilityTags ? sql`, ${CAPABILITY_TAGS_SELECT}` : sql``;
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
             e.price_asset,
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
        AND ${matches}
    )
    SELECT id::text AS id,
           resource_key,
           resource_url,
           description,
           price_amount,
           price_asset,
           pay_to,
           network,
           method,
           delivered_30d,
           paid_attempts_30d,
           result_unseen_30d,
           to_char(last_attempt_at AT TIME ZONE 'utc', ${ISO}) AS last_attempt_at${tagsSelect}
    FROM ranked
    ORDER BY wilson_lb DESC,
             delivered_30d DESC,
             last_attempt_at DESC,
             resource_key ASC,
             id ASC
    LIMIT ${limit}::int`;
}

export function findListingFromRow(r: Record<string, unknown>): FindListing {
  return {
    observatoryId: String(r.id),
    resourceKey: String(r.resource_key),
    url: String(r.resource_url),
    description: str(r.description),
    priceAmount: str(r.price_amount),
    priceAsset: str(r.price_asset),
    payTo: str(r.pay_to),
    capabilityTags: Object.prototype.hasOwnProperty.call(r, "capability_tags")
      ? capabilityTagsFromSql(r.capability_tags)
      : null,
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
  const includeCapabilityTags =
    opts.requireCapabilityTagsTable === true ||
    opts.includeCapabilityTags === true ||
    protectRankingBlendEnabled();
  try {
    const raw = await db.execute(findAlternativesSql(like, opts, includeCapabilityTags));
    return { fetchedAt, listings: await withFilledDescriptions(db, rowsOf(raw).map(findListingFromRow)) };
  } catch (error) {
    if (!isMissingCapabilityTagsTable(error)) throw error;
    if (opts.requireCapabilityTagsTable) throw new CapabilityTagsTableMissingError();
    if (!includeCapabilityTags) throw error;
    const raw = await db.execute(findAlternativesSql(like, opts, false));
    return { fetchedAt, listings: await withFilledDescriptions(db, rowsOf(raw).map(findListingFromRow)) };
  }
}