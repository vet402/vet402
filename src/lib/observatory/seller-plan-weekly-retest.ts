// ============================================================
// 売り手枠の host への、週 1 回の自動測り直し（定時 L1 の売り手依頼レーンに載せる）。
// 入口: sellerPlanWeeklyRetestRequests。呼び手: l1-runner。
// 条件: 枠の期限内・その host への購入試行が直近 7 日に無い・買える listing がある。
// 1 回の実行で載せる host 数は SELLER_PLAN_PRIORITY_SLOTS_PER_RUN を超えない（手動の依頼と同じ優先枠）。
// ============================================================
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerHostSql } from "@/lib/sellers/host";

import { publicPurchaseVisible } from "./blind";
import { sellerPlanBuyableListingWhere } from "./seller-plan-retest-waitlist";
import { sellerRequestReservationReleasedSql, isSellerRetestRequestActive } from "./seller-retest";
import {
  SELLER_PLAN_PRIORITY_SLOTS_PER_RUN,
  type SellerRetestRequest,
} from "./seller-retest-requests";

type Exec = { execute(q: SQL): Promise<unknown> };

const BASE_CAIP2 = "eip155:8453";

export const SELLER_PLAN_WEEKLY_REQUEST_PREFIX = "plan-weekly:";
export const SELLER_PLAN_WEEKLY_STALE_DAYS = 7;
export const SELLER_PLAN_WEEKLY_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;
const MS_PER_UTC_DAY = 24 * 60 * 60 * 1000;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

type Listing = { resource_url: string; pay_to: string; price_amount: string };

async function cheapestListing(db: Exec, host: string, maxUnits: bigint): Promise<Listing | null> {
  const row = rowsOf<Listing>(
    await db.execute(sql`
      SELECT e.resource_url, e.pay_to, e.price_amount
      FROM x402_endpoints e
      WHERE ${sellerPlanBuyableListingWhere(host, maxUnits)}
      ORDER BY (CASE WHEN e.price_amount ~ '^[1-9][0-9]{0,17}$' THEN e.price_amount::numeric END) ASC, e.resource_key ASC
      LIMIT 1
    `),
  )[0];
  return row ?? null;
}

/** 週1回の自動の測り直しで1回に払う上限（$0.25・特命 2026-12-16 の決定）。全体の上限 maxUnits より小さい方を使う。 */
export const SELLER_PLAN_WEEKLY_MAX_UNITS = 250_000n;

/** 枠の付与からの週番号（0 始まり）。同じ週は同じ id、次の週は新しい id。 */
export function sellerPlanWeeklyWeekIndex(periodStartMs: number, nowMs: number): number {
  if (nowMs < periodStartMs) return 0;
  return Math.floor((nowMs - periodStartMs) / SELLER_PLAN_WEEKLY_PERIOD_MS);
}

export function sellerPlanWeeklyRequestId(host: string, periodKey: string, weekIndex: number): string {
  return `${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}${host}:${periodKey}:${weekIndex}`;
}

export function sellerPlanWeeklyWeekStartMs(periodStartMs: number, weekIndex: number): number {
  return periodStartMs + weekIndex * SELLER_PLAN_WEEKLY_PERIOD_MS;
}

/** 枠週のうち初めて買いに行ってよい UTC 日（0..6 日目）。host・periodKey・weekIndex のハッシュで週ごとに変わる。 */
export function sellerPlanWeeklyDayOffsetInWeek(host: string, periodKey: string, weekIndex: number): number {
  const digest = createHash("sha256")
    .update(`seller-plan-weekly:v1:${host.toLowerCase()}:${periodKey}:${weekIndex}`, "utf8")
    .digest();
  return digest.readUInt32BE(0) % 7;
}

/** その UTC 日に週次の自動依頼をレーンに載せてよいか（週内の抽選日以降・週が終わる前）。 */
export function sellerPlanWeeklyBuyDueToday(input: {
  host: string;
  periodKey: string;
  weekIndex: number;
  periodStartMs: number;
  todayUtc: string;
}): boolean {
  const { host, periodKey, weekIndex, periodStartMs, todayUtc } = input;
  const weekStart = sellerPlanWeeklyWeekStartMs(periodStartMs, weekIndex);
  const weekEnd = weekStart + SELLER_PLAN_WEEKLY_PERIOD_MS;
  const todayMs = Date.parse(`${todayUtc}T12:00:00.000Z`);
  if (!Number.isFinite(todayMs) || todayMs < weekStart) return false;
  if (todayMs >= weekEnd) return false;
  const firstDueMs = weekStart + sellerPlanWeeklyDayOffsetInWeek(host, periodKey, weekIndex) * MS_PER_UTC_DAY;
  return todayMs >= firstDueMs;
}

/** 手動の依頼で、まだ完了も今日の試行も無く期限内の host。 */
export function openHandRetestHosts(
  handList: readonly SellerRetestRequest[],
  completed: ReadonlySet<string>,
  attemptedToday: ReadonlySet<string>,
  todayUtc: string,
): Set<string> {
  const out = new Set<string>();
  for (const req of handList) {
    const host = req.sellerDomain.toLowerCase();
    if (completed.has(req.id) || attemptedToday.has(req.id)) continue;
    if (!isSellerRetestRequestActive(req, todayUtc)) continue;
    out.add(host);
  }
  return out;
}

/** 同じ L1 回に既に並ぶ依頼（手書き・待ちリスト・週次）がある host。 */
export function hostsWithSellerRetestRequestInRun(
  catalog: readonly SellerRetestRequest[],
  completed: ReadonlySet<string>,
  attemptedToday: ReadonlySet<string>,
  todayUtc: string,
): Set<string> {
  const out = new Set<string>();
  for (const req of catalog) {
    const host = req.sellerDomain.toLowerCase();
    if (completed.has(req.id) || attemptedToday.has(req.id)) continue;
    if (!isSellerRetestRequestActive(req, todayUtc)) continue;
    out.add(host);
  }
  return out;
}

/**
 * 週次の自動測り直しを載せる host（純粋）。並びは host 名の昇順。
 * planHosts は小文字の枠期限内 host のみ。hostsWithPurchaseWithinWindow は 7 日以内に購入試行があった host。
 */
export function pickSellerPlanWeeklyRetestHosts(input: {
  planHosts: readonly string[];
  hostsWithPurchaseWithinWindow: ReadonlySet<string>;
  openHandHosts: ReadonlySet<string>;
  maxHosts: number;
}): string[] {
  const { planHosts, hostsWithPurchaseWithinWindow, openHandHosts, maxHosts } = input;
  if (maxHosts <= 0) return [];
  const eligible = [...planHosts]
    .map((h) => h.toLowerCase())
    .filter(
      (host) =>
        !hostsWithPurchaseWithinWindow.has(host) && !openHandHosts.has(host),
    )
    .sort((a, b) => a.localeCompare(b));
  return eligible.slice(0, maxHosts);
}

/** 公開記録に見える購入だけを数える（盲検中の行は除外）。 */
export function allSellerPlanWeeklyRetestHostCandidates(input: {
  planHosts: readonly string[];
  hostsWithPurchaseWithinWindow: ReadonlySet<string>;
  hostsWithRequestInRun: ReadonlySet<string>;
}): string[] {
  const { planHosts, hostsWithPurchaseWithinWindow, hostsWithRequestInRun } = input;
  return [...planHosts]
    .map((h) => h.toLowerCase())
    .filter(
      (host) =>
        !hostsWithPurchaseWithinWindow.has(host) && !hostsWithRequestInRun.has(host),
    )
    .sort((a, b) => a.localeCompare(b));
}

/** 枠の host のうち、直近 windowDays 日に endpoint への購入試行があった host（署名前に解放した依頼行は除く）。 */
export async function sellerPlanHostsWithRecentPurchaseAttempt(
  db: Exec,
  planHosts: ReadonlySet<string>,
  windowDays = SELLER_PLAN_WEEKLY_STALE_DAYS,
): Promise<Set<string>> {
  if (planHosts.size === 0) return new Set();
  const hosts = [...planHosts];
  try {
    const rows = rowsOf<{ host: string }>(
      await db.execute(sql`
        SELECT DISTINCT lower(${sellerHostSql(sql`e.resource_key`)}) AS host
        FROM x402_l1_purchases pu
        JOIN x402_endpoints e ON e.id = pu.endpoint_id
        WHERE pu.attempted_at > now() - (${String(windowDays)}::int * interval '1 day')
          AND NOT ${sellerRequestReservationReleasedSql("pu")}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
          AND lower(${sellerHostSql(sql`e.resource_key`)}) IN (${sql.join(
            hosts.map((h) => sql`${h}`),
            sql`, `,
          )})
      `),
    );
    return new Set(rows.map((r) => r.host.toLowerCase()));
  } catch (error) {
    if (isMissingSchemaError(error)) return new Set();
    throw error;
  }
}

type GrantRow = { host: string; period_key: string; period_start_ms: string; ends_on: string };

async function activePlanGrantRows(db: Exec, planHosts: ReadonlySet<string>): Promise<GrantRow[]> {
  if (planHosts.size === 0) return [];
  try {
    return rowsOf<GrantRow>(
      await db.execute(sql`
        SELECT lower(host) AS host,
               (extract(epoch FROM period_end) * 1000)::bigint::text AS period_key,
               (extract(epoch FROM (period_end - interval '30 days')) * 1000)::bigint::text AS period_start_ms,
               to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS ends_on
        FROM seller_plan_grants
        WHERE period_end > now()
      `),
    ).filter((row) => planHosts.has(row.host.toLowerCase()));
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

/**
 * 枠の host で 7 日以内に購入試行が無く、手動の依頼が開いていなければ週次の依頼を最大
 * SELLER_PLAN_PRIORITY_SLOTS_PER_RUN 件だけ足す。
 */
export async function sellerPlanWeeklyRetestRequests(
  db: Exec,
  planHosts: ReadonlySet<string>,
  handList: readonly SellerRetestRequest[],
  maxUnits: bigint,
  completed: ReadonlySet<string> = new Set(),
  opts: {
    attemptedToday?: ReadonlySet<string>;
    todayUtc?: string;
    maxHostsPerRun?: number;
    /** 同じ L1 回に並ぶ依頼（手書き＋待ちリストなど）。省略時は handList のみ。 */
    catalogInRun?: readonly SellerRetestRequest[];
    nowMs?: number;
  } = {},
): Promise<SellerRetestRequest[]> {
  const todayUtc = opts.todayUtc ?? new Date().toISOString().slice(0, 10);
  const attemptedToday = opts.attemptedToday ?? new Set<string>();
  const maxHostsPerRun = opts.maxHostsPerRun ?? SELLER_PLAN_PRIORITY_SLOTS_PER_RUN;
  const nowMs = opts.nowMs ?? Date.now();
  const catalogInRun = opts.catalogInRun ?? handList;

  const recent = await sellerPlanHostsWithRecentPurchaseAttempt(db, planHosts);
  const hostsWithRequestInRun = hostsWithSellerRetestRequestInRun(
    catalogInRun,
    completed,
    attemptedToday,
    todayUtc,
  );
  const hostOrder = allSellerPlanWeeklyRetestHostCandidates({
    planHosts: [...planHosts],
    hostsWithPurchaseWithinWindow: recent,
    hostsWithRequestInRun,
  });
  if (hostOrder.length === 0 || maxHostsPerRun <= 0) return [];

  const grantByHost = new Map(
    (await activePlanGrantRows(db, planHosts)).map((row) => [row.host.toLowerCase(), row] as const),
  );
  const out: SellerRetestRequest[] = [];
  const requestedOn = todayUtc;
  const cap = maxUnits < SELLER_PLAN_WEEKLY_MAX_UNITS ? maxUnits : SELLER_PLAN_WEEKLY_MAX_UNITS;

  for (const host of hostOrder) {
    if (out.length >= maxHostsPerRun) break;
    const grant = grantByHost.get(host);
    if (!grant) continue;
    const periodStartMs = Number(grant.period_start_ms);
    const periodStart = Number.isFinite(periodStartMs) ? periodStartMs : 0;
    const weekIndex = sellerPlanWeeklyWeekIndex(periodStart, nowMs);
    const id = sellerPlanWeeklyRequestId(host, grant.period_key, weekIndex);
    if (completed.has(id) || attemptedToday.has(id)) continue;
    if (
      !sellerPlanWeeklyBuyDueToday({
        host,
        periodKey: grant.period_key,
        weekIndex,
        periodStartMs: periodStart,
        todayUtc: requestedOn,
      })
    ) {
      continue;
    }
    const listing = await cheapestListing(db, host, cap);
    // SQL の絞り込みに加えてここでも上限を確かめる（価格が数で読めない行・上限超えは入れない）
    if (!listing || !/^[1-9][0-9]{0,17}$/.test(listing.price_amount) || BigInt(listing.price_amount) > cap) continue;
    out.push({
      id,
      requestedOn,
      sellerDomain: host,
      url: listing.resource_url,
      method: "GET",
      network: BASE_CAIP2,
      payTo: listing.pay_to,
      expiresOn: grant.ends_on,
      amountUnits: listing.price_amount,
      requestedBy: "vet402",
    });
  }
  return out;
}