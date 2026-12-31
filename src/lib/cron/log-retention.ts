// ============================================================
// LOG_RETENTION_DAYS、PurgeLogsResult、KEYLESS_DECISION_CALLER_RETENTION_DAYS、LOOKUP_CALLER_RETENTION_DAYS、SELLER_PAGE_VIEW_RETENTION_DAYS、purgeExpiredLogs を export する。
// 入口: LOG_RETENTION_DAYS、PurgeLogsResult、KEYLESS_DECISION_CALLER_RETENTION_DAYS、LOOKUP_CALLER_RETENTION_DAYS、SELLER_PAGE_VIEW_RETENTION_DAYS、purgeExpiredLogs。
// ============================================================
import { lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { dashboardSessions, ipRateLimits } from "@/lib/db/schema";
import { isMissingSchemaError } from "@/lib/db/pg-errors";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const LOG_RETENTION_DAYS = {
  free: 90,
  pro: 365,
  scale: 365,
} as const;

export type PurgeLogsResult = {
  trustEventsDeleted: number;
  sessionsDeleted: number;
  rateLimitsDeleted: number;
  /**
   * trust_events rows with no live api key (api_key_id NULL — unlinked at account deletion — or pointing at a
   * key that no longer exists) older than the free retention. vet402's own benchmark rows
   * (signals.kind = 'benchmark_seed', also key-less) are never counted here. 2026-12-08 privacy D1.
   */
  unlinkedTrustEventsDeleted: number;
  /**
   * keyless_daily_usage rows for UTC days before yesterday (2026-12-08 privacy D3). null when the table does
   * not exist yet (DDL not applied) — not the same as 0 deleted.
   */
  keylessDailyUsageDeleted: number | null;
  /** verification_requests rows whose raw requester IP was cleared. */
  requesterIpsScrubbed: number;
  /**
   * decision_lookup_callers rows older than LOOKUP_CALLER_RETENTION_DAYS (2026-09-29 audit round 5).
   * null when the table does not exist yet (DDL not applied) — not the same as 0 deleted.
   */
  lookupCallersDeleted: number | null;
  /**
   * keyless_decision_caller_days older than KEYLESS_DECISION_CALLER_RETENTION_DAYS,
   * plus day salts from before the current UTC day.
   * null when the tables are not in this database yet.
   */
  keylessDecisionCallerDaysDeleted: number | null;
  /**
   * seller_page_views_daily rows older than SELLER_PAGE_VIEW_RETENTION_DAYS (2026-12-12).
   * null when the table does not exist yet (DDL not applied) — not the same as 0 deleted.
   */
  sellerPageViewsDeleted: number | null;
  funnelEventsDeleted: number | null;
  /** decision_log_entries rows older than DECISION_LOG_ENTRY_RETENTION_DAYS. null when the table is missing. */
  decisionLogEntriesDeleted: number | null;
};

/** 日次の呼び手の回数の行を残す日数。塩は UTC の当日だけ残し、回数の行は 90 日残す。 */
export const KEYLESS_DECISION_CALLER_RETENTION_DAYS = 90;

/** decision_lookup_callers の保持日数。C2 の昇格は直近 7 日の問い合わせを見るので、それより 1 日長く持つ。 */
export const LOOKUP_CALLER_RETENTION_DAYS = 8;

/** seller_page_views_daily の保持日数。これより古い UTC 日の行を消す（day < 今日 UTC − 400 日）。 */
export const SELLER_PAGE_VIEW_RETENTION_DAYS = 400;

/** funnel_events の保持日数（trust layer P1a）。 */
export const FUNNEL_EVENT_RETENTION_DAYS = 35;

/** decision_log_entries の保持日数（同意した鍵の Celo 判定の 1 件記録）。 */
export const DECISION_LOG_ENTRY_RETENTION_DAYS = 180;

function cutoffDate(days: number): Date {
  return new Date(Date.now() - days * MS_PER_DAY);
}

export async function purgeExpiredLogs(): Promise<PurgeLogsResult> {
  const db = getDb();
  if (!db) {
    throw new Error("DATABASE_URL is not configured");
  }

  const freeCutoff = cutoffDate(LOG_RETENTION_DAYS.free).toISOString();
  const paidCutoff = cutoffDate(LOG_RETENTION_DAYS.pro).toISOString();
  const now = new Date();
  const nowIso = now.toISOString();

  // Paid retention is effectivePlanForKey, not the stored api_keys.plan.
  // scale stays paid. A future pro_until is pro. Expired USDC (pro_until <= now,
  // no Stripe subscription) is free and uses the 90-day delete. Stripe and a
  // null clock keep a stored pro. If pro_until is not on this database yet,
  // the clock is absent and the stored plan stands, the same as auth.
  const paidByClock = () => sql`(
    ak.plan = 'scale'
    OR (a.pro_until IS NOT NULL AND a.pro_until > ${nowIso}::timestamptz)
    OR (
      ak.plan = 'pro'
      AND NOT (
        a.pro_until IS NOT NULL
        AND a.pro_until <= ${nowIso}::timestamptz
        AND coalesce(a.stripe_subscription_id, '') = ''
      )
    )
  )`;
  let freeDeleted: unknown;
  let paidDeleted: unknown;
  try {
    [freeDeleted, paidDeleted] = await Promise.all([
      db.execute(sql`
        DELETE FROM trust_events te
        USING api_keys ak
        LEFT JOIN accounts a ON a.id = ak.user_id
        WHERE te.api_key_id = ak.id
          AND te.created_at < ${freeCutoff}
          AND NOT ${paidByClock()}
      `),
      db.execute(sql`
        DELETE FROM trust_events te
        USING api_keys ak
        LEFT JOIN accounts a ON a.id = ak.user_id
        WHERE te.api_key_id = ak.id
          AND te.created_at < ${paidCutoff}
          AND ${paidByClock()}
      `),
    ]);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    [freeDeleted, paidDeleted] = await Promise.all([
      db.execute(sql`
        DELETE FROM trust_events te
        USING api_keys ak
        WHERE te.api_key_id = ak.id
          AND ak.plan = 'free'
          AND te.created_at < ${freeCutoff}
      `),
      db.execute(sql`
        DELETE FROM trust_events te
        USING api_keys ak
        WHERE te.api_key_id = ak.id
          AND ak.plan IN ('pro', 'scale')
          AND te.created_at < ${paidCutoff}
      `),
    ]);
  }

  const [unlinkedDeleted, sessionsDeleted, rateLimitsDeleted, ipsScrubbed] =
    await Promise.all([
      // 2026-12-08 privacy D1: the two statements above join api_keys, so a row whose key is gone was never
      // purged. account-deletion.ts sets api_key_id to NULL on the deleted account's rows, and a key removed
      // by hand (docs/operations/account-deletion.md) leaves an id that matches no key. The privacy policy
      // says those query logs are "deleted on the schedule above", so they get the free 90 days: self-service
      // deletion only runs for free accounts, and for a key whose plan can no longer be read the shorter
      // period is the one that keeps the promise.
      //
      // vet402's own measurements are also key-less (benchmark/runner.ts and delivered-runner.ts write
      // api_key_id NULL with signals.kind = 'benchmark_seed') and must stay: they are the ledger /accuracy and
      // the benchmark reports are computed from. They are excluded by name. IS DISTINCT FROM keeps a row with
      // no signals or no kind in the purge, so an unnamed key-less row is treated as a query log, not kept.
      db.execute(sql`
        DELETE FROM trust_events te
        WHERE te.created_at < ${freeCutoff}
          AND (te.signals->>'kind') IS DISTINCT FROM 'benchmark_seed'
          AND (
            te.api_key_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM api_keys ak WHERE ak.id = te.api_key_id)
          )
      `),
      db.delete(dashboardSessions).where(lt(dashboardSessions.expiresAt, now)).returning(),
      db.delete(ipRateLimits).where(lt(ipRateLimits.resetAt, now)).returning(),
      // 2026-08-22 audit: verification_requests.requester_ip stores a raw client
      // IP (observatory/requests.ts) and was the one PII column this purge did
      // not know about — it accumulated forever.
      //
      // Period: the free 90 days. The queue is the keyless free surface; there
      // is no api key on the row to look a plan up from, so the free tier's
      // retention is the only one it can honestly claim.
      //
      // Scrubbed rather than deleted, which is the ONE deliberate difference
      // from the statements above. The probe this request produced records
      // `requestId` in its raw_response_meta, and the observatory's whole claim
      // is that a published measurement can be traced to what triggered it.
      // Dropping the row would break that link to save nothing: the IP is the
      // personal data, the row is provenance. So the IP goes and the row stays.
      db.execute(sql`
        UPDATE verification_requests
        SET requester_ip = NULL
        WHERE requester_ip IS NOT NULL
          AND created_at < ${freeCutoff}
      `),
    ]);

  // 2026-12-08 privacy D3: keyless_daily_usage（鍵なしの日ごとの無料枠。ip_hash = sha256(週の salt + IP)）は
  // 消す仕組みが無く溜まっていた。枠は UTC の当日だけを数える（keyless-daily/usage.ts）ので、前日より古い行は
  // 使い道が無い。日付の境目で前日の行をまだ読む呼び出しがあっても困らないよう、当日と前日は残す。
  // 表がまだ無い環境では他の掃除を落とさない——null で返す。
  let keylessDailyUsageDeleted: number | null = null;
  try {
    const yesterday = new Date(Date.now() - MS_PER_DAY).toISOString().slice(0, 10);
    keylessDailyUsageDeleted = sqlDeleteCount(
      await db.execute(sql`DELETE FROM keyless_daily_usage WHERE day < ${yesterday}::date`),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  // 2026-09-29 監査 5 周目: 問い合わせの重複除去の表（呼び手の HMAC）も 8 日で消す。表がまだ無い環境
  // （DDL 未適用）では他の掃除を落とさない——null で返す。
  let lookupCallersDeleted: number | null = null;
  try {
    const lookupCutoff = new Date(Date.now() - LOOKUP_CALLER_RETENTION_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
    lookupCallersDeleted = sqlDeleteCount(
      await db.execute(sql`DELETE FROM decision_lookup_callers WHERE day < ${lookupCutoff}`),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  // 2026-12-12: 回数の行は週の口に出すので 90 日残す。塩は UTC 日が変わると消す（前日以前は残さない）。
  // 表が無い DB では null。IP は列に無い。
  let keylessDecisionCallerDaysDeleted: number | null = null;
  try {
    const callerCutoff = new Date(Date.now() - KEYLESS_DECISION_CALLER_RETENTION_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const days = sqlDeleteCount(
      await db.execute(sql`DELETE FROM keyless_decision_caller_days WHERE day < ${callerCutoff}::date`),
    );
    const salts = sqlDeleteCount(
      await db.execute(sql`DELETE FROM keyless_decision_day_salts WHERE day < ${today}::date`),
    );
    keylessDecisionCallerDaysDeleted = days + salts;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  // 2026-12-12: /sellers/<host> の日次件数。host 名は公開の売り手名で、人には結び付かない。400 日より古い UTC 日を消す。
  // 表がまだ無い環境（DDL 未適用）では他の掃除を落とさない——null で返す。
  let sellerPageViewsDeleted: number | null = null;
  try {
    const sellerCutoff = new Date(Date.now() - SELLER_PAGE_VIEW_RETENTION_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
    sellerPageViewsDeleted = sqlDeleteCount(
      await db.execute(sql`DELETE FROM seller_page_views_daily WHERE day < ${sellerCutoff}::date`),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  let funnelEventsDeleted: number | null = null;
  try {
    const funnelCutoff = new Date(Date.now() - FUNNEL_EVENT_RETENTION_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
    funnelEventsDeleted = sqlDeleteCount(
      await db.execute(sql`DELETE FROM funnel_events WHERE day < ${funnelCutoff}::date`),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  let decisionLogEntriesDeleted: number | null = null;
  try {
    const decisionLogCutoff = new Date(Date.now() - DECISION_LOG_ENTRY_RETENTION_DAYS * MS_PER_DAY).toISOString();
    decisionLogEntriesDeleted = sqlDeleteCount(
      await db.execute(sql`DELETE FROM decision_log_entries WHERE decided_at < ${decisionLogCutoff}::timestamptz`),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  return {
    sellerPageViewsDeleted,
    lookupCallersDeleted,
    keylessDecisionCallerDaysDeleted,
    keylessDailyUsageDeleted,
    funnelEventsDeleted,
    decisionLogEntriesDeleted,
    unlinkedTrustEventsDeleted: sqlDeleteCount(unlinkedDeleted),
    trustEventsDeleted: sqlDeleteCount(freeDeleted) + sqlDeleteCount(paidDeleted),
    sessionsDeleted: sessionsDeleted.length,
    rateLimitsDeleted: rateLimitsDeleted.length,
    requesterIpsScrubbed: sqlDeleteCount(ipsScrubbed),
  };
}

/** rowCount for a raw DELETE/UPDATE, across the shapes the driver returns. */
function sqlDeleteCount(result: unknown): number {
  if (!result || typeof result !== "object") return 0;
  const meta = result as { rowCount?: number; count?: number };
  return Number(meta.rowCount ?? meta.count ?? 0);
}
