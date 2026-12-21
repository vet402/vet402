// ============================================================
// CDP Bazaar の active 行のうち、引退（HTTP 410）が続いて目録の同期でも見えなくなったものを閉じる。
//
// 狭い条件のみ（2026-12-21）:
//   source = cdp_bazaar, status = active,
//   直近7日以内に強い Bazaar 周回が1回以上閉じている（鮮度が古くないこと）
//   最新の L0 プローブが 410、直前の L0 プローブも 410（別の probed_at・出品と同じ HTTP method）、
//   同一 probed_at に 410 以外が混ざる時刻は 410 の証拠に数えない、
//   last_seen_at が 7 日より前。
// 書き込みは VET402_BAZAAR_RETIRED_410_DELIST=on のときだけ（既定 off）。
// VET402_BAZAAR_RETIRED_410_DELIST_DRY_RUN=on なら件数だけ（UPDATE しない）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { x402DelistingEvents } from "@/lib/db/schema";
import { CATALOG_SOURCE } from "./catalog-source";
import { readCdpPassFreshness } from "./catalog-freshness";
import { recordVerdictChangeOnCatalogStatus } from "./probe-transition";
import { logServerWarnSafe } from "@/lib/util/log-safe";

export const LOG_TAG_BAZAAR_RETIRED_410 = "observatory.bazaar-retired-410";
export const BAZAAR_RETIRED_410_DELIST_ENV = "VET402_BAZAAR_RETIRED_410_DELIST";
export const BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV = "VET402_BAZAAR_RETIRED_410_DELIST_DRY_RUN";
/** last_seen_at がこの日数より古い行だけ（Bazaar の同期で 7 日見えていない）。 */
export const BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS = 7;
/** 閉じる前に要求する、直近の完全な（弱くない）Bazaar 周回の日数窓。 */
export const BAZAAR_RETIRED_410_MIN_COMPLETE_PASS_DAYS = 7;
/** 1 回の catalog-sync 呼び出しで閉じてよい件数の上限。 */
export const BAZAAR_RETIRED_410_MAX_PER_RUN = 50;

/** 方法論 §4・llms.txt の Freshness と同じ英文（旗 off でも嘘にならない書き方）。 */
export const BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE =
  "When the environment variable VET402_BAZAAR_RETIRED_410_DELIST is on (default off), vet402 may mark an active CDP Bazaar listing delisted only after a complete CDP Bazaar catalog pass has finished within the last 7 days, when its latest two L0 probes both answered HTTP 410 at different times using the listing HTTP method, and the listing has not appeared in a Bazaar fetch for more than 7 days. L0 probes on a different HTTP method than the listing do not count. A single 410 probe, 410 probes that share the same probe time, 404, 5xx, or a timeout does not qualify. When the flag is off, vet402 logs how many rows would match at most once per UTC day.";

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
  /** catalog_gate_* のとき閉じない（件数は 0 として返す）。 */
  skipReason?: string;
};

type Db = NonNullable<ReturnType<typeof getDb>>;

const at = (d: Date) => sql`${d.toISOString()}::timestamptz`;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

/**
 * endpoint 行 `e` が、出品 method に一致する L0 だけを見て「別時刻に 410 が2回」あるか。
 * 同一 probed_at に 410 以外が1本でもあればその時刻は数えない。
 */
export function bazaarRetired410L0EvidenceSql(e = "e"): SQL {
  const ep = sql.raw(e);
  return sql`(
    WITH method_probes AS (
      SELECT p.probed_at, p.http_status
      FROM x402_l0_probes p
      WHERE p.endpoint_id = ${ep}.id AND p.method = ${ep}.method
    ),
    per_ts AS (
      SELECT probed_at, bool_and(http_status = 410) AS all_410
      FROM method_probes
      GROUP BY probed_at
    ),
    qualifying AS (
      SELECT probed_at FROM per_ts WHERE all_410
      ORDER BY probed_at DESC
      LIMIT 2
    )
    SELECT (SELECT count(*)::int FROM qualifying) = 2
      AND (SELECT count(DISTINCT probed_at)::int FROM qualifying) = 2
  )`;
}

/** 件数・UPDATE の picked で共通の WHERE（`e` = x402_endpoints の別名）。 */
export function bazaarRetired410CandidateWhereSql(now: Date, e = "e"): SQL {
  const ep = sql.raw(e);
  return sql`
    ${ep}.source = ${CATALOG_SOURCE}
    AND ${ep}.status = 'active'
    AND ${ep}.last_seen_at < ${at(now)} - make_interval(days => ${BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS})
    AND (${bazaarRetired410L0EvidenceSql(e)})`;
}

export type BazaarRetired410CatalogGate = { ok: true } | { ok: false; reason: string };

/** Bazaar 走査が古い・未完了のときは閉じない（強い周回・直近7日・36h 鮮度）。 */
export async function bazaarRetired410CatalogGate(db: Db, now: Date): Promise<BazaarRetired410CatalogGate> {
  const freshness = await readCdpPassFreshness(db, now);
  if (freshness.stale) {
    return { ok: false, reason: "bazaar_pass_stale" };
  }
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n
      FROM x402_catalog_passes cp
      WHERE cp.source = ${CATALOG_SOURCE}
        AND cp.weak = false
        AND cp.completed_at >= ${at(now)} - make_interval(days => ${BAZAAR_RETIRED_410_MIN_COMPLETE_PASS_DAYS})`),
  );
  if (Number(rows[0]?.n ?? 0) < 1) {
    return { ok: false, reason: "no_complete_bazaar_pass_7d" };
  }
  return { ok: true };
}

let offCountUtcDay: string | null = null;
let offCountCached = 0;

/** 試験用: 旗 off の日次カウントキャッシュを消す。 */
export function resetBazaarRetired410OffCountCacheForTests(): void {
  offCountUtcDay = null;
  offCountCached = 0;
}

/** 閉じる条件を満たす active な cdp_bazaar 行の件数（上限前）。 */
export async function countBazaarRetired410Candidates(now: Date): Promise<number> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n
      FROM x402_endpoints e
      WHERE ${bazaarRetired410CandidateWhereSql(now, "e")}`),
  );
  return Number(rows[0]?.n ?? 0);
}

async function countBazaarRetired410CandidatesThrottled(now: Date, enabled: boolean): Promise<number> {
  if (enabled) {
    return countBazaarRetired410Candidates(now);
  }
  const day = now.toISOString().slice(0, 10);
  if (offCountUtcDay === day) {
    return offCountCached;
  }
  const n = await countBazaarRetired410Candidates(now);
  offCountUtcDay = day;
  offCountCached = n;
  return n;
}

function todayUtcFrom(now: Date): string {
  return now.toISOString().slice(0, 10);
}

async function runClosureWrites(
  db: Db,
  input: { now: Date; today: string; breakBeforeDelistEvents?: boolean },
): Promise<string[]> {
  const flippedRaw = await db.execute(sql`
    WITH picked AS (
      SELECT e.id
      FROM x402_endpoints e
      WHERE ${bazaarRetired410CandidateWhereSql(input.now, "e")}
      ORDER BY e.last_seen_at ASC NULLS FIRST, e.id ASC
      LIMIT ${BAZAAR_RETIRED_410_MAX_PER_RUN}
    )
    UPDATE x402_endpoints e
    SET status = 'delisted', delisted_at = now()
    FROM picked p
    WHERE e.id = p.id
    RETURNING e.id::text AS id
  `);
  const closedIds = rowsOf<{ id: string }>(flippedRaw).map((r) => r.id);
  if (closedIds.length === 0) {
    return [];
  }
  if (input.breakBeforeDelistEvents) {
    throw new Error("bazaar_retired_410_test_break");
  }
  await db.insert(x402DelistingEvents).values(
    closedIds.map((endpointId) => ({
      endpointId,
      eventType: "delisted" as const,
      detectedOn: input.today,
      prevValue: { status: "active", reconcile: "bazaar_retired_410" },
      newValue: { status: "delisted" },
    })),
  );
  for (const endpointId of closedIds) {
    await recordVerdictChangeOnCatalogStatus(db, endpointId, "active", "delisted", input.today);
  }
  return closedIds;
}

/** status 更新・delisting event・verdict_changed を1トランザクションで書く。 */
export async function applyBazaarRetired410ClosureWrites(
  db: Db,
  input: { now: Date; today: string; breakBeforeDelistEvents?: boolean },
): Promise<string[]> {
  if (typeof (db as { batch?: unknown }).batch === "function") {
    return runClosureWrites(db, input);
  }
  return (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) =>
    runClosureWrites(tx as Db, input),
  );
}

/**
 * 候補を数え、旗が on で dry-run でなければ delisted にする。
 * 旗が off のときは件数だけログに出す（UPDATE しない）。件数 SQL は UTC 日1回まで。
 */
export async function delistBazaarRetired410Listings(input: { now: Date; detectedOn?: string }): Promise<BazaarRetired410Result> {
  const enabled = bazaarRetired410DelistEnabled();
  const dryRun = bazaarRetired410DelistDryRun();
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");

  const gate = await bazaarRetired410CatalogGate(db, input.now);
  if (!gate.ok) {
    logServerWarnSafe(
      LOG_TAG_BAZAAR_RETIRED_410,
      `catalog_gate=${gate.reason} candidates=0 enabled=${enabled} dryRun=${dryRun}`,
    );
    return { candidates: 0, closedIds: [], enabled, dryRun, skipReason: gate.reason };
  }

  const candidates = await countBazaarRetired410CandidatesThrottled(input.now, enabled);
  const write = enabled && !dryRun;

  logServerWarnSafe(
    LOG_TAG_BAZAAR_RETIRED_410,
    `candidates=${candidates} enabled=${enabled} dryRun=${dryRun} maxPerRun=${BAZAAR_RETIRED_410_MAX_PER_RUN}`,
  );

  if (!write || candidates === 0) {
    return { candidates, closedIds: [], enabled, dryRun };
  }

  const today = input.detectedOn ?? todayUtcFrom(input.now);
  const closedIds = await applyBazaarRetired410ClosureWrites(db, { now: input.now, today });
  return { candidates, closedIds, enabled, dryRun };
}