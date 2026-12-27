import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "./db/client";
import { isMissingSchemaError } from "./db/pg-errors";
import { apiKeys, watchlistEntries, x402Endpoints } from "./db/schema";
import { paidChangeNotifyEnabled } from "./observatory/paid-change-notify";
import { parseSellerHostParam, sellerHostSql } from "./sellers/host";
import {
  paidNotifyBlockedForOwner,
  sellerSelfExclusionForOwner,
} from "./observatory/seller-self-exclusion";
import { scoreAgentById, scoreWallet } from "./scoring/engine";
import { hasUnavailableInput } from "./scoring/verdict";
import { dispatchWebhookEvent } from "./webhooks";
import { invalidatePayeeCacheForVerdictChange } from "./payee/cache-guard";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { sellerChangeAlertsLimitFor, watchlistLimitFor, type BillingPlanId } from "@/lib/billing/plans";

// ============================================================
// Vouch — watchlist (N-15, 2026-08-05).
//
// The pull-API gap, closed: a customer who gated settlement on a score had
// no way to learn the world changed BETWEEN lookups. The watchlist inverts
// it — register targets once, the cron re-scores them, and a webhook fires
// ONLY when the recommendation moved (score jitter without a verdict change
// is stored but not pushed; a webhook that fires on noise trains its
// receiver to ignore it).
//
// The re-scan bypasses nothing: it calls the same engine with the same
// fail-closed rules, so a watchlist BLOCK is exactly what a live lookup
// would have returned.
// ============================================================

/** True when another watchlist entry cannot be created without exceeding the plan cap. */
export function watchlistCreateLimitReached(existingCount: number, plan: BillingPlanId): boolean {
  return existingCount >= watchlistLimitFor(plan);
}

/** Seller change alerts use their own cap (sellerChangeAlertsLimit), never the watchlist cap. */
export function sellerChangeAlertCreateLimitReached(existingCount: number, plan: BillingPlanId): boolean {
  return existingCount >= sellerChangeAlertsLimitFor(plan);
}

export interface WatchlistEntry {
  id: string;
  targetType: "agent" | "wallet" | "seller";
  target: string;
  chainId: number;
  lastScore: number | null;
  lastRecommendation: string | null;
  lastCheckedAt: string | null;
  active: boolean;
}

export async function listWatchlist(apiKeyId: string): Promise<WatchlistEntry[]> {
  const db = getDb();
  if (!db) return [];
  try {
    const rows = await db
      .select()
      .from(watchlistEntries)
      .where(eq(watchlistEntries.apiKeyId, apiKeyId));
    return rows.map((r) => ({
      id: r.id,
      targetType: r.targetType as WatchlistEntry["targetType"],
      target: r.target,
      chainId: r.chainId,
      lastScore: r.lastScore,
      lastRecommendation: r.lastRecommendation,
      lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      active: r.active,
    }));
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

export async function addWatch(params: {
  apiKeyId: string;
  ownerId?: string;
  plan: BillingPlanId;
  targetType: "agent" | "wallet" | "seller";
  target: string;
  chainId?: number;
}): Promise<
  | { id: string }
  | {
      error:
        | "limit_reached"
        | "store_unavailable"
        | "plan_upgrade_required"
        | "seller_self_watch"
        | "seller_not_found"
        | "unsupported_target_type";
    }
> {
  if (params.targetType === "seller") {
    if (!paidChangeNotifyEnabled()) return { error: "unsupported_target_type" };
    if (sellerChangeAlertsLimitFor(params.plan) <= 0) {
      return { error: "plan_upgrade_required" };
    }
    if (!params.ownerId) return { error: "store_unavailable" };
    if (await paidNotifyBlockedForOwner(params.ownerId)) return { error: "seller_self_watch" };
    const normalizedHost = parseSellerHostParam(params.target);
    if (!normalizedHost) return { error: "unsupported_target_type" };
    if (await sellerSelfExclusionForOwner(params.ownerId, normalizedHost)) {
      return { error: "seller_self_watch" };
    }
    const dbCheck = getDb();
    if (!dbCheck) return { error: "store_unavailable" };
    try {
      const found = await dbCheck
        .select({ id: x402Endpoints.id })
        .from(x402Endpoints)
        .where(sql`${sellerHostSql(sql`${x402Endpoints.resourceKey}`)} = ${normalizedHost}::text`)
        .limit(1);
      if (found.length === 0) return { error: "seller_not_found" };
    } catch (error) {
      if (isMissingSchemaError(error)) return { error: "store_unavailable" };
      throw error;
    }
    params = { ...params, target: normalizedHost };
  }
  const db = getDb();
  if (!db) return { error: "store_unavailable" };
  try {
    const isSeller = params.targetType === "seller";
    const count = await db
      .select({ n: sql<number>`count(*)` })
      .from(watchlistEntries)
      .where(
        and(
          eq(watchlistEntries.apiKeyId, params.apiKeyId),
          isSeller
            ? sql`${watchlistEntries.targetType} = 'seller'`
            : sql`${watchlistEntries.targetType} IN ('agent','wallet')`,
        ),
      );
    const existingCount = Number(count[0]?.n ?? 0);
    if (isSeller ? sellerChangeAlertCreateLimitReached(existingCount, params.plan) : watchlistCreateLimitReached(existingCount, params.plan)) {
      if (isSeller && params.plan === "free") {
        return { error: "plan_upgrade_required" };
      }
      return { error: "limit_reached" };
    }
    const inserted = await db
      .insert(watchlistEntries)
      .values({
        apiKeyId: params.apiKeyId,
        targetType: params.targetType,
        target: params.targetType === "seller" ? params.target : params.target.toLowerCase(),
        chainId: params.chainId ?? 8453,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { id: inserted[0].id };
    // conflict = already watched; find and return the existing row's id
    const existing = await db
      .select({ id: watchlistEntries.id })
      .from(watchlistEntries)
      .where(
        and(
          eq(watchlistEntries.apiKeyId, params.apiKeyId),
          eq(watchlistEntries.targetType, params.targetType),
          eq(
            watchlistEntries.target,
            params.targetType === "seller" ? params.target : params.target.toLowerCase(),
          ),
        ),
      )
      .limit(1);
    return existing[0] ? { id: existing[0].id } : { error: "store_unavailable" };
  } catch (error) {
    if (isMissingSchemaError(error)) return { error: "store_unavailable" };
    throw error;
  }
}

export async function removeWatch(apiKeyId: string, id: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    const deleted = await db
      .delete(watchlistEntries)
      .where(and(eq(watchlistEntries.id, id), eq(watchlistEntries.apiKeyId, apiKeyId)))
      .returning();
    return deleted.length > 0;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

/** Wall-clock budget of one pass. The route's maxDuration is 300 s, so a pass ends with time left to answer. */
export const WATCHLIST_SCAN_BUDGET_MS = 240_000;
const WATCHLIST_SCAN_CONCURRENCY = 4;

type WatchScanScore = {
  trustScore: number;
  recommendation: string;
  blockReason?: string | null;
  signals?: { sybil?: { flags?: string[] } };
};

/** The rule persistScoreResult uses: a score computed from an input vet402 could not read is not a measurement. */
function watchScoreReadable(result: WatchScanScore): boolean {
  return !hasUnavailableInput(result.signals?.sybil?.flags ?? []) && !result.blockReason?.endsWith("_unavailable");
}
export type WatchScanDeps = {
  now?: () => number;
  budgetMs?: number;
  score?: (row: typeof watchlistEntries.$inferSelect) => Promise<WatchScanScore>;
};

/**
 * One cron pass: re-score active entries of live keys, persist, webhook on verdict change.
 * Half of the workers take the entry checked longest ago first, the other half take entries in random order. The pass goes on until every entry is done or the
 * time budget is used, and `remaining` counts what is left for the next pass.
 */
export async function scanWatchlist(
  limit?: number,
  deps: WatchScanDeps = {},
): Promise<{
  scanned: number;
  changed: number;
  errors: number;
  remaining: number;
}> {
  const db = getDb();
  if (!db) return { scanned: 0, changed: 0, errors: 0, remaining: 0 };
  const now = deps.now ?? Date.now;
  const deadline = now() + (deps.budgetMs ?? WATCHLIST_SCAN_BUDGET_MS);
  const score =
    deps.score ??
    (async (row) =>
      row.targetType === "agent"
        ? scoreAgentById(BigInt(row.target), { apiKeyId: row.apiKeyId, chainId: row.chainId })
        : scoreWallet(row.target, { apiKeyId: row.apiKeyId }));
  let rows: (typeof watchlistEntries.$inferSelect)[];
  try {
    rows = (
      await db
        .select({ entry: watchlistEntries })
        .from(watchlistEntries)
        .innerJoin(apiKeys, eq(apiKeys.id, watchlistEntries.apiKeyId))
        .where(
          and(
            eq(watchlistEntries.active, true),
            isNull(apiKeys.revokedAt),
            sql`${watchlistEntries.targetType} IN ('agent','wallet')`,
          ),
        )
        .orderBy(sql`${watchlistEntries.lastCheckedAt} asc nulls first`, watchlistEntries.id)
    ).map((row) => row.entry);
  } catch (error) {
    if (isMissingSchemaError(error)) return { scanned: 0, changed: 0, errors: 0, remaining: 0 };
    throw error;
  }
  const due = limit === undefined ? rows : rows.slice(0, limit);

  let scanned = 0;
  let changed = 0;
  let errors = 0;
  const scanOne = async (row: (typeof due)[number]): Promise<void> => {
    scanned += 1;
    try {
      const result = await score(row);
      if (!watchScoreReadable(result)) {
        // 読めなかった回は、判定も時刻も書かない。最後に確かめたのが古いまま残り、次の回で先に見る。
        errors += 1;
        return;
      }

      const verdictChanged =
        row.lastRecommendation !== null && row.lastRecommendation !== result.recommendation;

      await db
        .update(watchlistEntries)
        .set({
          lastScore: result.trustScore,
          lastRecommendation: result.recommendation,
          lastCheckedAt: new Date(),
        })
        .where(eq(watchlistEntries.id, row.id));

      if (verdictChanged) {
        changed += 1;
        // H-3: a worsened verdict (a drain flipping ALLOW→WARN/BLOCK is the
        // canonical cause) must also drop the wallet from the buyer-side payee
        // cache, or a buyer lookup keeps replaying the pre-drain ALLOW for up
        // to the 5-min TTL. Best-effort, in-process (see cache-guard's note).
        invalidatePayeeCacheForVerdictChange({
          targetType: row.targetType as "agent" | "wallet",
          target: row.target,
          previous: row.lastRecommendation,
          current: result.recommendation,
        });
        await dispatchWebhookEvent(row.apiKeyId, "watch.verdict_changed", {
          watchId: row.id,
          targetType: row.targetType,
          target: row.target,
          chainId: row.chainId,
          previous: { score: row.lastScore, recommendation: row.lastRecommendation },
          current: { score: result.trustScore, recommendation: result.recommendation },
        }).catch((error) => logServerErrorSafe("watchlist_webhook", error));
      }
    } catch (error) {
      errors += 1;
      logServerErrorSafe("watchlist_scan_entry", error);
    }
  };
  // 半分は古い順、半分は無作為の順に読み、どの行にも順番が回るようにする。
  const taken = new Set<string>();
  const worker = async (queue: typeof due): Promise<void> => {
    for (const row of queue) {
      if (now() >= deadline) return;
      if (taken.has(row.id)) continue;
      taken.add(row.id);
      await scanOne(row);
    }
  };
  const anyOrder = due
    .map((row) => ({ row, k: Math.random() }))
    .sort((a, b) => a.k - b.k)
    .map(({ row }) => row);
  await Promise.all(Array.from({ length: WATCHLIST_SCAN_CONCURRENCY }, (_, i) => worker(i % 2 === 0 ? due : anyOrder)));
  const remaining = rows.length - scanned;
  if (remaining > 0) logServerErrorSafe("watchlist_scan_remaining", new Error(`remaining=${remaining}`));
  return { scanned, changed, errors, remaining };
}

// ============================================================
// Bulk seller watches (P1, 2026-12-13).
//
// An intermediary (facilitator, marketplace, listing site) holds many sellers. Registering them one
// POST at a time is the step that stops it. This adds up to BULK_SELLER_WATCH_MAX hosts in one call,
// through the same addWatch path (same plan cap, same self-watch and not-found checks), and reports
// each host's outcome. Once the plan cap is hit, the rest are reported as limit_reached without
// another write.
// ============================================================

export const BULK_SELLER_WATCH_MAX = 100;

export type BulkSellerWatchStatus =
  | "added"
  | "already_watched"
  | "duplicate_in_request"
  | "invalid_host"
  | "seller_not_found"
  | "seller_self_watch"
  | "limit_reached"
  | "not_attempted";

export interface BulkSellerWatchResult {
  input: string;
  host: string | null;
  status: BulkSellerWatchStatus;
  id?: string;
}

/** A listing usually holds resource URLs or resource keys, not bare hosts: take the host part. */
export function bulkInputToHost(input: string): string {
  const t = input.trim();
  if (/^https?:\/\//i.test(t)) {
    try {
      return new URL(t).host;
    } catch {
      return "";
    }
  }
  return t.split(/[/?#]/)[0] ?? "";
}

/** Pure: normalize hosts, mark invalid ones and repeats, keep the request order. */
export function planBulkSellerTargets(
  inputs: string[],
  alreadyWatched: ReadonlySet<string>,
): Array<{ input: string; host: string | null; pre: BulkSellerWatchStatus | null }> {
  const seen = new Set<string>();
  return inputs.map((input) => {
    const host = parseSellerHostParam(bulkInputToHost(input));
    if (!host) return { input, host: null, pre: "invalid_host" as const };
    if (seen.has(host)) return { input, host, pre: "duplicate_in_request" as const };
    seen.add(host);
    if (alreadyWatched.has(host)) return { input, host, pre: "already_watched" as const };
    return { input, host, pre: null };
  });
}

export async function addSellerWatchesBulk(params: {
  apiKeyId: string;
  ownerId?: string;
  plan: BillingPlanId;
  targets: string[];
}): Promise<
  | { results: BulkSellerWatchResult[]; limit: number; used: number }
  | { error: "plan_upgrade_required" | "unsupported_target_type" | "store_unavailable"; results?: BulkSellerWatchResult[] }
> {
  if (!paidChangeNotifyEnabled()) return { error: "unsupported_target_type" };
  const limit = sellerChangeAlertsLimitFor(params.plan);
  if (limit <= 0) return { error: "plan_upgrade_required" };
  if (!params.ownerId) return { error: "store_unavailable" };

  const existing = (await listWatchlist(params.apiKeyId)).filter((w) => w.targetType === "seller");
  const watched = new Set(existing.map((w) => w.target));
  const watchedId = new Map(existing.map((w) => [w.target, w.id]));
  const plan = planBulkSellerTargets(params.targets, watched);

  const results: BulkSellerWatchResult[] = [];
  let capHit = false;
  let storeDown = false;
  for (const p of plan) {
    if (p.pre) {
      results.push({
        input: p.input,
        host: p.host,
        status: p.pre,
        ...(p.pre === "already_watched" && p.host ? { id: watchedId.get(p.host) } : {}),
      });
      continue;
    }
    if (capHit || storeDown) {
      results.push({ input: p.input, host: p.host, status: capHit ? "limit_reached" : "not_attempted" });
      continue;
    }
    let r: Awaited<ReturnType<typeof addWatch>>;
    try {
      r = await addWatch({
        apiKeyId: params.apiKeyId,
        ownerId: params.ownerId,
        plan: params.plan,
        targetType: "seller",
        target: p.host!,
      });
    } catch (error) {
      logServerErrorSafe("watchlist_sellers_bulk_item", error);
      r = { error: "store_unavailable" };
    }
    if ("id" in r) {
      results.push({ input: p.input, host: p.host, status: "added", id: r.id });
    } else if (r.error === "limit_reached" || r.error === "plan_upgrade_required") {
      capHit = true;
      results.push({ input: p.input, host: p.host, status: "limit_reached" });
    } else if (r.error === "seller_not_found" || r.error === "seller_self_watch") {
      results.push({ input: p.input, host: p.host, status: r.error });
    } else if (r.error === "unsupported_target_type") {
      results.push({ input: p.input, host: p.host, status: "invalid_host" });
    } else {
      storeDown = true;
      results.push({ input: p.input, host: p.host, status: "not_attempted" });
    }
  }
  if (storeDown) return { error: "store_unavailable", results };
  const used = watched.size + results.filter((r) => r.status === "added").length;
  return { results, limit, used };
}
