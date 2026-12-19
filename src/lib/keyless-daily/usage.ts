// ============================================================
// KeylessDailySlot、tryConsumeKeylessDailyFreeSlot、readKeylessDailyCount、isPaymentAuthorization、keylessDailyAppliesToRequest、resolveKeylessDailyIp を export する。
// 入口: KeylessDailySlot、tryConsumeKeylessDailyFreeSlot、readKeylessDailyCount、isPaymentAuthorization、keylessDailyAppliesToRequest、resolveKeylessDailyIp。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { utcDay } from "@/lib/api/keyless-week";
import { getClientIp } from "@/lib/api/client-ip";
import { keylessDailyIpHash } from "@/lib/api/keyless-callers";
import { KEYLESS_DAILY_FREE_LIMIT, keylessDailyEnabled } from "./config";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { recordKeylessDailyLimitReachedClientUsage, type ClientUsageRoute } from "@/lib/api/client-usage";

export type KeylessDailySlot = "allowed" | "exceeded" | "unavailable";

/**
 * 無料の 1 回を数える。reachedRoute を渡すと、この 1 回で count が上限ちょうどになったとき（その呼び手のその日の
 * 無料の最後の 1 回）に keyless_daily_limit_reached を 1 足す（2026-12-14・週の口の食い違いの欄）。応答は変えない。
 */
export async function tryConsumeKeylessDailyFreeSlot(
  ipHash: string,
  day: string = utcDay(),
  reachedRoute?: ClientUsageRoute,
): Promise<KeylessDailySlot> {
  const db = getDb();
  if (!db) return "unavailable";
  try {
    const rows = rowsOf<{ count: number }>(
      await db.execute(sql`
        INSERT INTO keyless_daily_usage (ip_hash, day, count)
        VALUES (${ipHash}, ${day}::date, 1)
        ON CONFLICT (ip_hash, day) DO UPDATE
          SET count = keyless_daily_usage.count + 1
          WHERE keyless_daily_usage.count < ${KEYLESS_DAILY_FREE_LIMIT}
        RETURNING count
      `),
    );
    if (rows.length === 0) return "exceeded";
    if (reachedRoute && Number(rows[0]?.count) === KEYLESS_DAILY_FREE_LIMIT) recordKeylessDailyLimitReachedClientUsage(reachedRoute);
    return "allowed";
  } catch (error) {
    if (isMissingSchemaError(error)) return "unavailable";
    logAndSwallowSafe("keyless_daily.usage")(error);
    return "unavailable";
  }
}

export async function readKeylessDailyCount(ipHash: string, day: string = utcDay()): Promise<number | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const rows = rowsOf<{ count: number }>(
      await db.execute(sql`SELECT count FROM keyless_daily_usage WHERE ip_hash = ${ipHash} AND day = ${day}::date`),
    );
    return rows[0]?.count ?? 0;
  } catch {
    return null;
  }
}

/** An `Authorization: Payment …` header is an MPP payment credential, not an API key. */
export function isPaymentAuthorization(request: Request): boolean {
  return (request.headers.get("authorization") ?? "").trimStart().startsWith("Payment ");
}

/**
 * Who the daily cap applies to: every caller without a valid API key, counted by IP.
 * No exemption by User-Agent, Referer or Sec-Fetch-Site: a caller can set all of
 * them, so they would turn the cap off for anyone who asks. `hasValidKey` is
 * decided by the route (a bogus Authorization header does not skip the cap).
 */
export function keylessDailyAppliesToRequest(request: Request, opts: { hasValidKey?: boolean } = {}): boolean {
  if (!keylessDailyEnabled()) return false;
  return !opts.hasValidKey;
}

export async function resolveKeylessDailyIp(request: Request): Promise<string | null> {
  return keylessDailyIpHash(getClientIp(request));
}