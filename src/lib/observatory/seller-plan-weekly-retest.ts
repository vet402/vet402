// ============================================================
// 売り手枠の host への、週 1 回の自動測り直し（定時 L1 の売り手依頼レーンに載せる）。
// 入口: sellerPlanWeeklyRetestRequests。呼び手: l1-runner。
// 条件: 枠の期限内・その host への購入試行が直近 7 日に無い・買える listing がある。
// 1 回の実行で載せる host 数は SELLER_PLAN_PRIORITY_SLOTS_PER_RUN を超えない（手動の依頼と同じ優先枠）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerHostSql } from "@/lib/sellers/host";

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

/**
 * 週次の自動測り直しを載せる host（純粋）。並びは host 名の昇順で枠数まで。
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

type GrantRow = { host: string; period_key: string; ends_on: string };

async function activePlanGrantRows(db: Exec, planHosts: ReadonlySet<string>): Promise<GrantRow[]> {
  if (planHosts.size === 0) return [];
  try {
    return rowsOf<GrantRow>(
      await db.execute(sql`
        SELECT lower(host) AS host,
               (extract(epoch FROM period_end) * 1000)::bigint::text AS period_key,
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
  } = {},
): Promise<SellerRetestRequest[]> {
  const todayUtc = opts.todayUtc ?? new Date().toISOString().slice(0, 10);
  const attemptedToday = opts.attemptedToday ?? new Set<string>();
  const maxHostsPerRun = opts.maxHostsPerRun ?? SELLER_PLAN_PRIORITY_SLOTS_PER_RUN;

  const recent = await sellerPlanHostsWithRecentPurchaseAttempt(db, planHosts);
  const openHand = openHandRetestHosts(handList, completed, attemptedToday, todayUtc);
  const picked = pickSellerPlanWeeklyRetestHosts({
    planHosts: [...planHosts],
    hostsWithPurchaseWithinWindow: recent,
    openHandHosts: openHand,
    maxHosts: maxHostsPerRun,
  });
  if (picked.length === 0) return [];

  const grantByHost = new Map(
    (await activePlanGrantRows(db, planHosts)).map((row) => [row.host.toLowerCase(), row] as const),
  );
  const out: SellerRetestRequest[] = [];
  const requestedOn = todayUtc;
  for (const host of picked) {
    const grant = grantByHost.get(host);
    if (!grant) continue;
    const id = `${SELLER_PLAN_WEEKLY_REQUEST_PREFIX}${host}:${grant.period_key}`;
    if (completed.has(id)) continue;
    const cap = maxUnits < SELLER_PLAN_WEEKLY_MAX_UNITS ? maxUnits : SELLER_PLAN_WEEKLY_MAX_UNITS;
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