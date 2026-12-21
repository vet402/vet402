// ============================================================
// CDP Bazaar の active 行のうち、引退（HTTP 410）が続いて目録の同期でも見えなくなったものを閉じる。
//
// 狭い条件のみ（2026-12-21）:
//   source = cdp_bazaar, status = active,
//   最新の L0 プローブが 410、直前の L0 プローブも 410（別の probed_at）、
//   last_seen_at が 7 日より前。
// 書き込みは VET402_BAZAAR_RETIRED_410_DELIST=on のときだけ（既定 off）。
// VET402_BAZAAR_RETIRED_410_DELIST_DRY_RUN=on なら件数だけ（UPDATE しない）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402DelistingEvents } from "@/lib/db/schema";
import { CATALOG_SOURCE } from "./catalog-source";
import { recordVerdictChangeOnCatalogStatus } from "./probe-transition";
import { logServerWarnSafe } from "@/lib/util/log-safe";

export const LOG_TAG_BAZAAR_RETIRED_410 = "observatory.bazaar-retired-410";
export const BAZAAR_RETIRED_410_DELIST_ENV = "VET402_BAZAAR_RETIRED_410_DELIST";
export const BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV = "VET402_BAZAAR_RETIRED_410_DELIST_DRY_RUN";
/** last_seen_at がこの日数より古い行だけ（Bazaar の同期で 7 日見えていない）。 */
export const BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS = 7;
/** 1 回の catalog-sync 呼び出しで閉じてよい件数の上限。 */
export const BAZAAR_RETIRED_410_MAX_PER_RUN = 50;

/** 方法論 §4・llms.txt の Freshness と同じ英文（旗 off でも嘘にならない書き方）。 */
export const BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE =
  "When the environment variable VET402_BAZAAR_RETIRED_410_DELIST is on (default off), vet402 may mark an active CDP Bazaar listing delisted if its latest two L0 probes both answered HTTP 410 at different times and the listing has not appeared in a Bazaar fetch for more than 7 days. A single 410 probe, 404, 5xx, or a timeout does not qualify. When the flag is off, vet402 only logs how many rows would match.";

export function bazaarRetired410DelistEnabled(): boolean {
  return process.env[BAZAAR_RETIRED_410_DELIST_ENV]?.trim().toLowerCase() === "on";
}

export function bazaarRetired410DelistDryRun(): boolean {
  return process.env[BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]?.trim().toLowerCase() === "on";
}

export type BazaarRetired410Result = {
  candidates: number;
  closedIds: string[];
  enabled: boolean;
  dryRun: boolean;
};

const at = (d: Date) => sql`${d.toISOString()}::timestamptz`;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

/** 閉じる条件を満たす active な cdp_bazaar 行の件数（上限前）。 */
export async function countBazaarRetired410Candidates(now: Date): Promise<number> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n
      FROM x402_endpoints e
      WHERE e.source = ${CATALOG_SOURCE}
        AND e.status = 'active'
        AND e.last_seen_at < ${at(now)} - make_interval(days => ${BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS})
        AND (
          SELECT p.http_status FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id
          ORDER BY p.probed_at DESC
          LIMIT 1
        ) = 410
        AND (
          SELECT p.http_status FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id
          ORDER BY p.probed_at DESC
          OFFSET 1
          LIMIT 1
        ) = 410
        AND (
          SELECT count(*) FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id AND p.http_status = 410
        ) >= 2`),
  );
  return Number(rows[0]?.n ?? 0);
}

function todayUtcFrom(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * 候補を数え、旗が on で dry-run でなければ delisted にする。
 * 旗が off のときは件数だけログに出す（UPDATE しない）。
 */
export async function delistBazaarRetired410Listings(input: { now: Date; detectedOn?: string }): Promise<BazaarRetired410Result> {
  const enabled = bazaarRetired410DelistEnabled();
  const dryRun = bazaarRetired410DelistDryRun();
  const candidates = await countBazaarRetired410Candidates(input.now);
  const write = enabled && !dryRun;

  logServerWarnSafe(
    LOG_TAG_BAZAAR_RETIRED_410,
    `candidates=${candidates} enabled=${enabled} dryRun=${dryRun} maxPerRun=${BAZAAR_RETIRED_410_MAX_PER_RUN}`,
  );

  if (!write || candidates === 0) {
    return { candidates, closedIds: [], enabled, dryRun };
  }

  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const today = input.detectedOn ?? todayUtcFrom(input.now);

  const flippedRaw = await db.execute(sql`
    WITH picked AS (
      SELECT e.id
      FROM x402_endpoints e
      WHERE e.source = ${CATALOG_SOURCE}
        AND e.status = 'active'
        AND e.last_seen_at < ${at(input.now)} - make_interval(days => ${BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS})
        AND (
          SELECT p.http_status FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id
          ORDER BY p.probed_at DESC
          LIMIT 1
        ) = 410
        AND (
          SELECT p.http_status FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id
          ORDER BY p.probed_at DESC
          OFFSET 1
          LIMIT 1
        ) = 410
        AND (
          SELECT count(*) FROM x402_l0_probes p
          WHERE p.endpoint_id = e.id AND p.http_status = 410
        ) >= 2
      ORDER BY e.last_seen_at ASC NULLS FIRST
      LIMIT ${BAZAAR_RETIRED_410_MAX_PER_RUN}
    )
    UPDATE x402_endpoints e
    SET status = 'delisted', delisted_at = now()
    FROM picked p
    WHERE e.id = p.id
    RETURNING e.id::text AS id
  `);
  const flipped = rowsOf<{ id: string }>(flippedRaw);
  const closedIds = flipped.map((r) => r.id);
  if (closedIds.length === 0) {
    return { candidates, closedIds: [], enabled, dryRun };
  }

  await db.insert(x402DelistingEvents).values(
    closedIds.map((endpointId) => ({
      endpointId,
      eventType: "delisted" as const,
      detectedOn: today,
      prevValue: { status: "active", reconcile: "bazaar_retired_410" },
      newValue: { status: "delisted" },
    })),
  );
  for (const endpointId of closedIds) {
    await recordVerdictChangeOnCatalogStatus(db, endpointId, "active", "delisted", today);
  }
  return { candidates, closedIds, enabled, dryRun };
}