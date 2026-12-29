// ============================================================
// KeylessDailySlot、KeylessDailyPool、keylessDailyPoolLimit、keylessDailyRowId、tryConsumeKeylessDailyFreeSlot、AccountDailySlot、tryConsumeAccountDailyFreeSlot、refundAccountDailyFreeSlot、readKeylessDailyCount、isPaymentAuthorization、keylessDailyAppliesToRequest、resolveKeylessDailyIp を export する。
// 入口: KeylessDailySlot、KeylessDailyPool、keylessDailyPoolLimit、keylessDailyRowId、tryConsumeKeylessDailyFreeSlot、AccountDailySlot、tryConsumeAccountDailyFreeSlot、refundAccountDailyFreeSlot、readKeylessDailyCount、isPaymentAuthorization、keylessDailyAppliesToRequest、resolveKeylessDailyIp。
// ============================================================
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { utcDay } from "@/lib/api/keyless-week";
import { getClientIp } from "@/lib/api/client-ip";
import { keylessDailyIpHash } from "@/lib/api/keyless-callers";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled } from "./config";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { recordKeylessDailyLimitReachedClientUsage, type ClientUsageRoute } from "@/lib/api/client-usage";

export type KeylessDailySlot = "allowed" | "exceeded" | "unavailable";

/** 口座の無料の 1 回を使った先（口座と UTC の日）。戻す時に同じ行を引く。 */
export type AccountDailySlot = { accountId: string; day: string };

/** 鍵なしの日の枠。check = /api/v1/check と decision の 2 つの口、mcp = /check のページと MCP の道具。別々に数える。 */
export type KeylessDailyPool = "check" | "mcp";

export function keylessDailyPoolLimit(pool: KeylessDailyPool): number {
  return pool === "check" ? KEYLESS_DAILY_CHECK_LIMIT : KEYLESS_DAILY_MCP_LIMIT;
}

/**
 * keyless_daily_usage の ip_hash の列に入れる値。表の形（主キー ip_hash, day）は変えず、check の枠だけ前置きを付けて別の行にする。
 * mcp の枠は今までの行のまま。
 */
export function keylessDailyRowId(ipHash: string, pool: KeylessDailyPool): string {
  return pool === "check" ? `check:${ipHash}` : ipHash;
}

/** 上限の手前なら 1 足して新しい数を返す。上限なら null。1 文なので、同時に来ても上限を超えない。 */
async function consumeDailyRow(db: NonNullable<ReturnType<typeof getDb>>, rowId: string, day: string, limit: number): Promise<number | null> {
  const rows = rowsOf<{ count: number }>(
    await db.execute(sql`
      INSERT INTO keyless_daily_usage (ip_hash, day, count)
      VALUES (${rowId}, ${day}::date, 1)
      ON CONFLICT (ip_hash, day) DO UPDATE
        SET count = keyless_daily_usage.count + 1
        WHERE keyless_daily_usage.count < ${limit}
      RETURNING count
    `),
  );
  return rows.length === 0 ? null : Number(rows[0]?.count);
}

/**
 * 無料の 1 回を数える。reachedRoute を渡すと、この 1 回で count が上限ちょうどになったとき（その呼び手のその日の
 * 無料の最後の 1 回）に keyless_daily_limit_reached を 1 足す（2026-12-14・週の口の食い違いの欄）。応答は変えない。
 */
export async function tryConsumeKeylessDailyFreeSlot(
  ipHash: string,
  pool: KeylessDailyPool,
  day: string = utcDay(),
  reachedRoute?: ClientUsageRoute,
): Promise<KeylessDailySlot> {
  const db = getDb();
  if (!db) return "unavailable";
  try {
    const limit = keylessDailyPoolLimit(pool);
    const count = await consumeDailyRow(db, keylessDailyRowId(ipHash, pool), day, limit);
    if (count === null) return "exceeded";
    if (reachedRoute && count === limit) recordKeylessDailyLimitReachedClientUsage(reachedRoute);
    return "allowed";
  } catch (error) {
    if (isMissingSchemaError(error)) return "unavailable";
    logAndSwallowSafe("keyless_daily.usage")(error);
    return "unavailable";
  }
}

/** 口座の行。口座の id はそのまま置かず hash にする（行は鍵なしの行と同じく前日より古いものから消える）。 */
function accountDailyRowId(accountId: string): string {
  return `account:${createHash("sha256").update(accountId).digest("hex")}`;
}

/**
 * Free の口座の鍵つき decision の、その UTC 日の無料の 1 回を数える（2026-12-28）。口座の鍵を全部合わせて数えるので、
 * 鍵を増やしても作り直しても増えない。表が無い・読めない時は unavailable（呼び手は月の枠から引く）。旗とプランは
 * 呼び手（rate-limit.ts の consumeDailyFreeRateLimit）が先に見る。
 */
export async function tryConsumeAccountDailyFreeSlot(accountId: string, day: string): Promise<KeylessDailySlot> {
  try {
    const db = getDb();
    if (!db) return "unavailable";
    const count = await consumeDailyRow(db, accountDailyRowId(accountId), day, KEYLESS_DAILY_CHECK_LIMIT);
    return count === null ? "exceeded" : "allowed";
  } catch (error) {
    if (!isMissingSchemaError(error)) logAndSwallowSafe("keyless_daily.account_usage")(error);
    return "unavailable";
  }
}

/** 答えを返せなかった回の無料の 1 回を、使った口座と日の行へ戻す。投げない。 */
export async function refundAccountDailyFreeSlot(slot: AccountDailySlot): Promise<void> {
  try {
    await getDb()?.execute(sql`
      UPDATE keyless_daily_usage SET count = greatest(count - 1, 0)
      WHERE ip_hash = ${accountDailyRowId(slot.accountId)} AND day = ${slot.day}::date
    `);
  } catch (error) {
    logAndSwallowSafe("keyless_daily.account_refund")(error);
  }
}

export async function readKeylessDailyCount(ipHash: string, pool: KeylessDailyPool, day: string = utcDay()): Promise<number | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const rows = rowsOf<{ count: number }>(
      await db.execute(sql`SELECT count FROM keyless_daily_usage WHERE ip_hash = ${keylessDailyRowId(ipHash, pool)} AND day = ${day}::date`),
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