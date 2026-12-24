// Pick one Celo listing for first-call and /connect#celo curl examples (server only).
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { decide, invalidateDecisionCache } from "@/lib/decision/decide";
import { getDb } from "@/lib/db/client";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  CELO_EXAMPLE_NETWORK,
  type CeloPublicExample,
} from "@/lib/docs/celo-example-snippets";

export type { CeloPublicExample } from "@/lib/docs/celo-example-snippets";
export {
  CELO_EXAMPLE_NETWORK,
  celoExampleDecisionCurl,
  celoExampleDecisionUrl,
  connectCeloDecisionCurl,
} from "@/lib/docs/celo-example-snippets";

export const CELO_EXAMPLE_DECIDE_TIMEOUT_MS = 2_000;
export const CELO_EXAMPLE_CACHE_SECONDS = 600;

type CeloExampleRow = {
  id: string;
  resource_url: string;
  method: string | null;
};

const CANDIDATE_LIMIT = 40;

async function loadCeloExampleCandidateRows(): Promise<CeloExampleRow[]> {
  const db = getDb();
  if (!db) return [];
  const dp = deliveredPredicate("pu");
  const ledgerExclude = notDeliveryLedgerPurchaseSql("pu");
  const visible = publicPurchaseVisible("pu");
  try {
    const raw = await db.execute(sql`
      WITH latest_delivered AS (
        SELECT DISTINCT ON (pu.endpoint_id)
          pu.endpoint_id,
          pu.attempted_at,
          pu.pay_to,
          pu.amount_units,
          pu.asset,
          pu.network
        FROM x402_l1_purchases pu
        WHERE pu.attempted_at > now() - interval '30 days'
          AND ${sql.raw(visible)}
          AND ${sql.raw(ledgerExclude)}
          AND ${sql.raw(dp)}
        ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id ASC
      )
      SELECT e.id::text AS id, e.resource_url, e.method, ld.attempted_at
      FROM x402_endpoints e
      INNER JOIN latest_delivered ld ON ld.endpoint_id = e.id
      WHERE e.network = ${CELO_EXAMPLE_NETWORK}
        AND ${operatorExclusionPredicate("e")}
        AND ${notSellerRetestRequestSourceSql()}
        AND lower(coalesce(e.pay_to, '')) = lower(coalesce(ld.pay_to, ''))
        AND e.price_amount IS NOT DISTINCT FROM ld.amount_units
        AND e.price_asset IS NOT DISTINCT FROM ld.asset
        AND e.network IS NOT DISTINCT FROM ld.network
      ORDER BY ld.attempted_at DESC, e.id ASC
      LIMIT ${CANDIDATE_LIMIT}
    `);
    return rowsOf<CeloExampleRow & { attempted_at?: string }>(raw).map((r) => ({
      id: r.id,
      resource_url: r.resource_url,
      method: r.method,
    }));
  } catch (error) {
    logServerErrorSafe("celo_example_candidates", error);
    return [];
  }
}

function deadlineExpired(startedAt: number): boolean {
  return Date.now() - startedAt >= CELO_EXAMPLE_DECIDE_TIMEOUT_MS;
}

/** Uncached pick. Returns null when the database is missing, nothing qualifies, or decide times out. */
export async function pickCeloPublicExample(): Promise<CeloPublicExample | null> {
  const startedAt = Date.now();
  const rows = await loadCeloExampleCandidateRows();
  if (deadlineExpired(startedAt)) return null;
  for (const row of rows) {
    if (deadlineExpired(startedAt)) return null;
    invalidateDecisionCache(row.id);
    let verdict: Awaited<ReturnType<typeof decide>>;
    try {
      verdict = await decide({ role: "payer", observatoryId: row.id, operatorBlacklist: false, skipScore: true });
    } catch (error) {
      logServerErrorSafe("celo_example_decide", error);
      continue;
    }
    if (!verdict || verdict.recommendation !== "ALLOW") continue;
    const method = (row.method ?? "GET").toUpperCase();
    return {
      observatoryId: row.id,
      url: row.resource_url,
      method,
      network: CELO_EXAMPLE_NETWORK,
    };
  }
  return null;
}

const cachedPick = unstable_cache(
  async () => pickCeloPublicExample(),
  ["celo-public-example"],
  { revalidate: CELO_EXAMPLE_CACHE_SECONDS },
);

/** Cached up to 10 minutes for page renders. */
export async function getCeloPublicExample(): Promise<CeloPublicExample | null> {
  try {
    return await cachedPick();
  } catch (error) {
    logServerErrorSafe("celo_example_cache", error);
    return null;
  }
}

/** Test hook: bypass Next cache. */
export async function getCeloPublicExampleForTests(): Promise<CeloPublicExample | null> {
  return pickCeloPublicExample();
}