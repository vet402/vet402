// Pick one Celo listing for first-call and /connect#celo curl examples (server only).
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { checkSeller, type CheckSellerDeps } from "@/lib/mcp/tools";
import { mcpDeps } from "@/lib/mcp/deps";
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

/** Thrown for timeouts and DB read failures so Next cache does not store a false empty result. */
export class CeloExampleTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CeloExampleTransientError";
  }
}

type CeloExampleRow = {
  id: string;
  resource_url: string;
  method: string | null;
};

const CANDIDATE_LIMIT = 40;

type CeloExampleTestHooks = {
  checkSeller?: (deps: CheckSellerDeps, input: { url: string; method?: string; network?: string }) => ReturnType<typeof checkSeller>;
  loadCandidateRows?: () => Promise<CeloExampleRow[]>;
  deadlineMs?: number;
};

let testHooks: CeloExampleTestHooks | null = null;

/** Test hook: slow or alternate readers without touching production cache. */
export function setCeloPublicExampleTestHooks(hooks: CeloExampleTestHooks | null): void {
  testHooks = hooks;
}

async function loadCeloExampleCandidateRows(): Promise<CeloExampleRow[]> {
  if (testHooks?.loadCandidateRows) return testHooks.loadCandidateRows();
  const db = getDb();
  if (!db) throw new CeloExampleTransientError("celo_example_db_missing");
  const dp = deliveredPredicate("pu");
  const ledgerExclude = notDeliveryLedgerPurchaseSql("pu");
  const visible = publicPurchaseVisible("pu");
  const raw = await db.execute(sql`
    WITH celo_listings AS (
      SELECT e.id, e.resource_url, e.method, e.pay_to, e.price_amount, e.price_asset, e.network
      FROM x402_endpoints e
      WHERE e.network = ${CELO_EXAMPLE_NETWORK}
        AND ${operatorExclusionPredicate("e")}
        AND ${notSellerRetestRequestSourceSql()}
    ),
    latest_delivered AS (
      SELECT DISTINCT ON (pu.endpoint_id)
        pu.endpoint_id,
        pu.attempted_at,
        pu.pay_to,
        pu.amount_units,
        pu.asset,
        pu.network
      FROM x402_l1_purchases pu
      INNER JOIN celo_listings cl ON cl.id = pu.endpoint_id
      WHERE pu.attempted_at > now() - interval '30 days'
        AND pu.network = ${CELO_EXAMPLE_NETWORK}
        AND ${sql.raw(visible)}
        AND ${sql.raw(ledgerExclude)}
        AND ${sql.raw(dp)}
      ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id ASC
    )
    SELECT cl.id::text AS id, cl.resource_url, cl.method, ld.attempted_at
    FROM celo_listings cl
    INNER JOIN latest_delivered ld ON ld.endpoint_id = cl.id
    WHERE lower(coalesce(cl.pay_to, '')) = lower(coalesce(ld.pay_to, ''))
      AND cl.price_amount IS NOT DISTINCT FROM ld.amount_units
      AND cl.price_asset IS NOT DISTINCT FROM ld.asset
      AND cl.network IS NOT DISTINCT FROM ld.network
    ORDER BY ld.attempted_at DESC, cl.id ASC
    LIMIT ${CANDIDATE_LIMIT}
  `);
  return rowsOf<CeloExampleRow & { attempted_at?: string }>(raw).map((r) => ({
    id: r.id,
    resource_url: r.resource_url,
    method: r.method,
  }));
}

function observatoryIdFromRecordUrl(recordUrl: string | null | undefined): string | null {
  if (!recordUrl) return null;
  const marker = "/observatory/e/";
  const i = recordUrl.indexOf(marker);
  if (i < 0) return null;
  const id = recordUrl.slice(i + marker.length);
  return id.length > 0 ? id : null;
}

async function checkSellerForCeloExample(
  url: string,
  method: string,
): Promise<Awaited<ReturnType<typeof checkSeller>>> {
  const run = testHooks?.checkSeller ?? checkSeller;
  return run(mcpDeps(), { url, method, network: CELO_EXAMPLE_NETWORK });
}

async function matchesPublicDecisionUrl(row: CeloExampleRow): Promise<boolean> {
  const method = (row.method ?? "GET").toUpperCase();
  let seller: Awaited<ReturnType<typeof checkSeller>>;
  try {
    seller = await checkSellerForCeloExample(row.resource_url, method);
  } catch (error) {
    logServerErrorSafe("celo_example_check_seller", error);
    throw new CeloExampleTransientError("celo_example_check_seller");
  }
  if (seller.not_in_catalog || seller.network_unmatched) return false;
  if (seller.recommendation !== "ALLOW") return false;
  const matchedId = observatoryIdFromRecordUrl(seller.record_url);
  return matchedId !== null && matchedId.toLowerCase() === row.id.toLowerCase();
}

async function raceCeloExamplePick(deadlineMs: number, work: () => Promise<CeloPublicExample | null>): Promise<CeloPublicExample | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const task = work();
  task.then(
    () => {},
    () => {},
  );
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deadlineMs);
    });
  const result = await Promise.race([
      task.then((value) => {
        if (timer) clearTimeout(timer);
        return value;
      }),
      timeout,
    ]);
    if (result === null) {
      void task.catch(() => {});
      throw new CeloExampleTransientError("celo_example_timeout");
    }
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function pickCeloPublicExampleCore(): Promise<CeloPublicExample | null> {
  let rows: CeloExampleRow[];
  try {
    rows = await loadCeloExampleCandidateRows();
  } catch (error) {
    if (error instanceof CeloExampleTransientError) throw error;
    logServerErrorSafe("celo_example_candidates", error);
    throw new CeloExampleTransientError("celo_example_candidates");
  }
  for (const row of rows) {
    if (!(await matchesPublicDecisionUrl(row))) continue;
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

/** Uncached pick. Returns null when the database is missing, nothing qualifies, or work times out. */
export async function pickCeloPublicExample(): Promise<CeloPublicExample | null> {
  const deadlineMs = testHooks?.deadlineMs ?? CELO_EXAMPLE_DECIDE_TIMEOUT_MS;
  try {
    return await raceCeloExamplePick(deadlineMs, pickCeloPublicExampleCore);
  } catch (error) {
    if (error instanceof CeloExampleTransientError) return null;
    throw error;
  }
}

const cachedPick = unstable_cache(
  async () => pickCeloPublicExampleCore(),
  ["celo-public-example"],
  { revalidate: CELO_EXAMPLE_CACHE_SECONDS },
);

/** Cached up to 10 minutes for page renders. Transient failures are not cached. */
export async function getCeloPublicExample(): Promise<CeloPublicExample | null> {
  const deadlineMs = testHooks?.deadlineMs ?? CELO_EXAMPLE_DECIDE_TIMEOUT_MS;
  try {
    return await raceCeloExamplePick(deadlineMs, () => cachedPick());
  } catch (error) {
    if (error instanceof CeloExampleTransientError) return null;
    logServerErrorSafe("celo_example_cache", error);
    return null;
  }
}

/** Test hook: bypass Next cache. */
export async function getCeloPublicExampleForTests(): Promise<CeloPublicExample | null> {
  return pickCeloPublicExample();
}