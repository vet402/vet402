// ============================================================
// 売り手枠の host への、週 1 回の自動測り直し（定時 L1 の売り手依頼レーンに載せる）。
// 入口: sellerPlanWeeklyRetestRequests。呼び手: l1-runner。
// 条件: 枠の期限内・その host への購入試行が直近 7 日に無い・買える listing がある。
// 1 回の実行で載せる host 数は SELLER_PLAN_PRIORITY_SLOTS_PER_RUN を超えない（手動の依頼と同じ優先枠）。
// ============================================================
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";

import { loadActiveSellerPlanGrantClasses } from "@/lib/billing/seller-plan-weekly";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerHostSql } from "@/lib/sellers/host";

import { MAX_PER_PURCHASE_UNITS } from "./max-purchase-units";

import { BLIND_WALLET_KEY_ENV, normalizeObservatoryPrivateKey } from "./blind-purchase";
import { publicPurchaseVisible } from "./blind";
import {
  sellerPlanBuyableListingOrderSql,
  sellerPlanBuyableListingWhere,
  sellerPlanRetestCallFromListing,
} from "./seller-plan-retest-waitlist";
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

/** 同一 UTC 日に l1-purchase が複数回走るときの粗い時間帯（定時 + 管理側の追加起動）。 */
export const SELLER_PLAN_WEEKLY_L1_RUN_SLOTS_PER_UTC_DAY = 8;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

type Listing = {
  resource_url: string;
  pay_to: string;
  price_amount: string;
  method: string | null;
  declared_input: unknown;
};

async function cheapestListing(db: Exec, host: string, maxUnits: bigint): Promise<Listing | null> {
  const row = rowsOf<Listing>(
    await db.execute(sql`
      SELECT e.resource_url, e.pay_to, e.price_amount, e.method, e.declared_input
      FROM x402_endpoints e
      WHERE ${sellerPlanBuyableListingWhere(host, maxUnits)}
      ORDER BY ${sellerPlanBuyableListingOrderSql()}
      LIMIT 1
    `),
  )[0];
  return row ?? null;
}

/** 週1回の自動の測り直しで1回に払う既定上限（$0.25）。外部が払った有効枠のみ MAX_PER_PURCHASE_UNITS まで引き上げる。 */
export const SELLER_PLAN_WEEKLY_MAX_UNITS = 250_000n;

/** 1 host・1 回の週次測り直しで使う上限（maxUnits より大きくしない）。台帳が読めない・own・台帳無しは $0.25。 */
export function sellerPlanWeeklyRetestCapUnits(
  maxUnits: bigint,
  grantClass: { own: boolean; hasSellerPlanLedger: boolean } | undefined,
): bigint {
  const paidExternal =
    grantClass !== undefined && grantClass.hasSellerPlanLedger && !grantClass.own;
  const hostCap = paidExternal ? MAX_PER_PURCHASE_UNITS : SELLER_PLAN_WEEKLY_MAX_UNITS;
  return maxUnits < hostCap ? maxUnits : hostCap;
}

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

/** 週次の購入日を決める塩（盲検財布鍵・ログや応答に出さない）。無ければ週次は載せない。 */
export function sellerPlanWeeklySchedulingPepper(
  env: NodeJS.ProcessEnv = process.env,
  override?: string | null,
): string | null {
  if (override !== undefined) return override;
  return normalizeObservatoryPrivateKey(env[BLIND_WALLET_KEY_ENV]?.trim() ?? "");
}

function sellerPlanWeeklySchedulingDigest(
  schedulingPepper: string,
  host: string,
  periodKey: string,
  weekIndex: number,
): Buffer {
  return createHash("sha256")
    .update(
      `seller-plan-weekly:v2:${host.toLowerCase()}:${periodKey}:${weekIndex}:${schedulingPepper}`,
      "utf8",
    )
    .digest();
}

/** 枠週のうち初めて買いに行ってよい UTC 日（0..6 日目）。pepper 無しは null。 */
export function sellerPlanWeeklyDayOffsetInWeek(
  host: string,
  periodKey: string,
  weekIndex: number,
  schedulingPepper: string | null,
): number | null {
  if (!schedulingPepper) return null;
  const digest = sellerPlanWeeklySchedulingDigest(schedulingPepper, host, periodKey, weekIndex);
  return digest.readUInt32BE(0) % 7;
}

/** 抽選 UTC 日のうち、どの L1 起動回に載せるか（0 .. SLOTS-1）。pepper 無しは null。 */
export function sellerPlanWeeklyRunSlotOnDueDay(
  host: string,
  periodKey: string,
  weekIndex: number,
  schedulingPepper: string | null,
): number | null {
  if (!schedulingPepper) return null;
  const digest = sellerPlanWeeklySchedulingDigest(schedulingPepper, host, periodKey, weekIndex);
  return digest.readUInt32BE(4) % SELLER_PLAN_WEEKLY_L1_RUN_SLOTS_PER_UTC_DAY;
}

export function sellerPlanWeeklyL1RunSlotIndex(nowMs: number): number {
  const d = new Date(nowMs);
  const minuteOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
  const slotMinutes = (24 * 60) / SELLER_PLAN_WEEKLY_L1_RUN_SLOTS_PER_UTC_DAY;
  const slot = Math.floor(minuteOfDay / slotMinutes);
  return Math.min(SELLER_PLAN_WEEKLY_L1_RUN_SLOTS_PER_UTC_DAY - 1, Math.max(0, slot));
}

/**
 * その UTC 日・この L1 起動回に週次の自動依頼を載せてよいか。
 * pepper が無い環境では常に false。抽選日以降の週内後日はどの回でも可（取りこぼし救済）。
 */
export function sellerPlanWeeklyBuyDue(input: {
  host: string;
  periodKey: string;
  weekIndex: number;
  periodStartMs: number;
  todayUtc: string;
  nowMs: number;
  schedulingPepper: string | null;
}): boolean {
  const { host, periodKey, weekIndex, periodStartMs, todayUtc, nowMs, schedulingPepper } = input;
  const dayOffset = sellerPlanWeeklyDayOffsetInWeek(host, periodKey, weekIndex, schedulingPepper);
  if (dayOffset === null) return false;
  const weekStart = sellerPlanWeeklyWeekStartMs(periodStartMs, weekIndex);
  const weekEnd = weekStart + SELLER_PLAN_WEEKLY_PERIOD_MS;
  const todayStartMs = Date.parse(`${todayUtc}T00:00:00.000Z`);
  if (!Number.isFinite(todayStartMs) || todayStartMs < weekStart) return false;
  if (todayStartMs >= weekEnd) return false;
  const dueDayStartMs = weekStart + dayOffset * MS_PER_UTC_DAY;
  if (todayStartMs < dueDayStartMs) return false;
  if (todayStartMs > dueDayStartMs) return true;
  const runSlot = sellerPlanWeeklyRunSlotOnDueDay(host, periodKey, weekIndex, schedulingPepper);
  if (runSlot === null) return false;
  return sellerPlanWeeklyL1RunSlotIndex(nowMs) === runSlot;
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
    /** 試験用。未指定なら盲検財布鍵から塩を読む。null なら週次を載せない。 */
    schedulingPepper?: string | null;
  } = {},
): Promise<SellerRetestRequest[]> {
  const todayUtc = opts.todayUtc ?? new Date().toISOString().slice(0, 10);
  const attemptedToday = opts.attemptedToday ?? new Set<string>();
  const maxHostsPerRun = opts.maxHostsPerRun ?? SELLER_PLAN_PRIORITY_SLOTS_PER_RUN;
  const nowMs = opts.nowMs ?? Date.now();
  const catalogInRun = opts.catalogInRun ?? handList;
  const schedulingPepper = sellerPlanWeeklySchedulingPepper(process.env, opts.schedulingPepper);
  if (!schedulingPepper) return [];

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
  const grantClassByHost = await loadActiveSellerPlanGrantClasses(db, planHosts);
  const out: SellerRetestRequest[] = [];
  const requestedOn = todayUtc;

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
      !sellerPlanWeeklyBuyDue({
        host,
        periodKey: grant.period_key,
        weekIndex,
        periodStartMs: periodStart,
        todayUtc: requestedOn,
        nowMs,
        schedulingPepper,
      })
    ) {
      continue;
    }
    const cap = sellerPlanWeeklyRetestCapUnits(maxUnits, grantClassByHost.get(host));
    const listing = await cheapestListing(db, host, cap);
    // SQL の絞り込みに加えてここでも上限を確かめる（価格が数で読めない行・上限超えは入れない）
    if (!listing || !/^[1-9][0-9]{0,17}$/.test(listing.price_amount) || BigInt(listing.price_amount) > cap) continue;
    const call = sellerPlanRetestCallFromListing(listing);
    if (!call) continue;
    out.push({
      id,
      requestedOn,
      sellerDomain: host,
      url: listing.resource_url,
      method: call.method,
      network: BASE_CAIP2,
      payTo: listing.pay_to,
      expiresOn: grant.ends_on,
      amountUnits: listing.price_amount,
      requestedBy: "vet402",
    });
  }
  return out;
}