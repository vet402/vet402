// ============================================================
// 公開 API の入口ガード: API キー認証（authenticateApiRequest）、
// レート制限（applyRateLimit / refundRateLimitUnits）、応答ヘッダ付与。
// route.ts は authorizeApiRequest、または authenticateApiRequest と applyRateLimit で枠を確保する。
// ============================================================
import { NextResponse } from "next/server";
import { authenticateRequest } from "./auth";
import {
  consumeDailyFreeRateLimit,
  consumeRateLimit,
  rateLimitHeaders,
  secondsUntilNextUtcDay,
  refundRateLimit,
  type RateLimitResult,
} from "./rate-limit";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { dailyAndMonthlyUsedNextStep, quotaExceededNextStep } from "./next-step";
import { markKeyedRequest } from "./keyed-request";
import { consumeIpRateLimit, ipBucketKey } from "./ip-rate-limit";
import { prepaidConfigured } from "@/lib/billing/plans";
import { sumActivePrepaidRemaining } from "@/lib/db/prepaid";
import { currentUsagePeriod } from "./rate-limit";
import {
  claimQuota100Notice,
  claimQuota80Notice,
  clearQuotaNotice,
  forgetQuotaNoticeMemo,
  quotaNoticeMark,
  quotaNoticeThreshold,
  quota100NoticeHeaders,
  quotaMarkKey,
  quotaExceededProFields,
  quotaNoticeForResult,
  quotaNoticeHeaders,
  QUOTA_NOTICE_MARK_WINDOW_MS,
  setQuotaNotice,
  type ClaimDeps,
} from "./quota-notice";
import { eq, sql } from "drizzle-orm";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { getDb } from "@/lib/db/client";
import { apiKeys, ipRateLimits } from "@/lib/db/schema";

const RATE_LIMIT_UNAVAILABLE_RETRY_AFTER_SEC = 30;

/** authenticateApiRequest が返した ctx → その要求。applyRateLimit が 80% の通知を要求へ結ぶ（withKeyedUsage が本文に載せる）。 */
const ctxRequest = new WeakMap<object, Request>();

const defaultQuotaNoticeDeps: ClaimDeps = {
  loadKey: async (apiKeyId) => {
    const db = getDb();
    if (!db) return null;
    const rows = await db
      .select({ userId: apiKeys.userId, ownerRelation: apiKeys.ownerRelation })
      .from(apiKeys)
      .where(eq(apiKeys.id, apiKeyId))
      .limit(1);
    return rows[0] ?? null;
  },
  markOnce: async (level, accountId, period) => {
    const db = getDb();
    if (!db) return false;
    const bucket = ipBucketKey(quotaMarkKey(level, accountId, period));
    try {
      // 表を月の途中で作ったとき: 表が無い間に桶で通知を出していたら、表に記録するだけで通知は出さない。
      // 時刻は桶の作られた時刻（reset_at − 窓）。
      const prior = rowsOf<{ at: string }>(
        await db.execute(sql`
          SELECT (reset_at - make_interval(secs => ${QUOTA_NOTICE_MARK_WINDOW_MS / 1000}))::text AS at
          FROM ip_rate_limits
          WHERE bucket_key = ${bucket} AND reset_at > now() AND count >= 1
          LIMIT 1
        `),
      );
      if (prior.length > 0) {
        await db.execute(sql`
          INSERT INTO quota_notices (account_id, period, level, notified_at)
          VALUES (${accountId}::uuid, ${period}, ${level}, ${prior[0].at}::timestamptz)
          ON CONFLICT (account_id, period, level) DO NOTHING
        `);
        return false;
      }
      const raw = await db.execute(sql`
        INSERT INTO quota_notices (account_id, period, level)
        VALUES (${accountId}::uuid, ${period}, ${level})
        ON CONFLICT (account_id, period, level) DO NOTHING
        RETURNING 1 AS n
      `);
      return rowsOf<{ n: number }>(raw).length > 0;
    } catch (error) {
      // 表（scripts/sql/2026-12-16-quota-notices.sql）が無い間は、1 回だけを ip_rate_limits の桶で持つ。
      if (!isMissingSchemaError(error)) throw error;
      return (await consumeIpRateLimit(quotaMarkKey(level, accountId, period), 1, QUOTA_NOTICE_MARK_WINDOW_MS)).allowed;
    }
  },
  releaseMark: async (level, accountId, period) => {
    const db = getDb();
    if (!db) return;
    try {
      await db.execute(sql`
        DELETE FROM quota_notices WHERE account_id = ${accountId}::uuid AND period = ${period} AND level = ${level}
      `);
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
    }
    // 表が無かった間の桶も消す（表を作った後に、桶を見て通知を出さない、にならないように）。
    await db.delete(ipRateLimits).where(eq(ipRateLimits.bucketKey, ipBucketKey(quotaMarkKey(level, accountId, period))));
  },
  prepaidRemaining: async (accountId) => {
    if (!prepaidConfigured()) return 0;
    try {
      return await sumActivePrepaidRemaining(accountId);
    } catch {
      return null;
    }
  },
  period: currentUsagePeriod,
};

let quotaNoticeDeps: ClaimDeps = defaultQuotaNoticeDeps;

/** 試験だけが使う。null で既定に戻す。 */
export function __setQuotaNoticeDepsForTest(deps: ClaimDeps | null): void {
  quotaNoticeDeps = deps ?? defaultQuotaNoticeDeps;
}

/** 試験だけが使う（既定の deps を包んで数えるため）。 */
export function __defaultQuotaNoticeDepsForTest(): ClaimDeps {
  return defaultQuotaNoticeDeps;
}

export type AuthorizedContext = {
  apiKeyId: string;
  /** 鍵の持ち主（api-keys.ts ApiKeyRecord.ownerId）。古い呼び手・テストの形のために省略可。 */
  ownerId?: string;
  plan: string;
  rateLimit: RateLimitResult;
};

export type AuthenticatedContext = {
  apiKeyId: string;
  ownerId?: string;
  plan: string;
};

export async function authenticateApiRequest(
  request: Request,
): Promise<{ ok: true; ctx: AuthenticatedContext } | { ok: false; error: NextResponse }> {
  const auth = await authenticateRequest(request);
  // 2026-12-14: 照合の結果を要求に印として残す（withKeyedUsage が 2xx の応答のときだけ鍵つきの日次に数える）。
  markKeyedRequest(request, auth.ok ? (auth.apiKeyId ?? null) : null);
  if (!auth.ok) {
    return { ok: false, error: auth.error! };
  }

  const ctx: AuthenticatedContext = { apiKeyId: auth.apiKeyId!, ownerId: auth.ownerId, plan: auth.plan! };
  ctxRequest.set(ctx, request);
  return { ok: true, ctx };
}

export async function applyRateLimit(
  ctx: AuthenticatedContext,
  units = 1,
  /** 口座の今日の無料の decision も使い切っている（applyDecisionRateLimit だけが渡す）。429 は次の 00:00 UTC を案内する。 */
  dailyFreeUsedUp = false,
): Promise<{ ok: true; rateLimit: RateLimitResult } | { ok: false; error: NextResponse }> {
  let rateLimit: RateLimitResult;
  try {
    rateLimit = await consumeRateLimit(ctx.apiKeyId, ctx.plan, units);
  } catch (error) {
    // 2026-09-29 監査4周目: 月次枠の DB が不通のとき、例外がそのまま鍵ありの全経路を 500 にしていた。
    // 枠を数えられないなら答えない（fail-closed）——ただし「使いすぎ」の 429 ではなく 503。
    logServerErrorSafe("rate_limit.consume_unavailable", error);
    return {
      ok: false,
      error: NextResponse.json(
        { error: "rate_limit_unavailable", retryAfter: RATE_LIMIT_UNAVAILABLE_RETRY_AFTER_SEC },
        { status: 503, headers: { "Retry-After": String(RATE_LIMIT_UNAVAILABLE_RETRY_AFTER_SEC) } },
      ),
    };
  }
  if (!rateLimit.allowed) {
    const headers = rateLimitHeaders(rateLimit);
    const retryAfter = dailyFreeUsedUp ? secondsUntilNextUtcDay() : rateLimit.retryAfter;
    if (retryAfter) {
      headers["Retry-After"] = String(retryAfter);
    }
    // 2026-12-16: その月の最初の上限の 429（無料・self を除く）に、100% の通知の印を 1 回だけ残す。
    const first100 = await claimQuota100Notice(
      { apiKeyId: ctx.apiKeyId, plan: ctx.plan, usage: rateLimit.usage, limit: rateLimit.limit, units },
      quotaNoticeDeps,
    );
    if (first100) Object.assign(headers, quota100NoticeHeaders());

    return {
      ok: false,
      error: NextResponse.json(
        {
          error: "rate_limit_exceeded",
          retryAfter,
          usage: rateLimit.usage,
          limit: rateLimit.limit,
          // 2026-11-29: 行き止まりにしない。語と既存の欄は変えずに、次の一手と URL を足す。
          ...(dailyFreeUsedUp ? dailyAndMonthlyUsedNextStep(rateLimit.limit) : quotaExceededNextStep(rateLimit.limit, ctx.plan)),
          // 2026-12-16: 無料の鍵だけ、Pro（USDC）の入口と中身を機械が読める欄で足す（ref=quota100）。
          ...quotaExceededProFields(ctx.plan),
        },
        { status: 429, headers },
      ),
    };
  }

  // 2026-12-16: 無料の鍵がこの回で月の枠の 80% をまたいだら、月に 1 回だけ通知を結ぶ（quota-notice.ts）。
  const notice = await claimQuota80Notice(
    {
      apiKeyId: ctx.apiKeyId,
      plan: ctx.plan,
      usage: rateLimit.usage,
      limit: rateLimit.limit,
      units,
      source: rateLimit.source,
    },
    quotaNoticeDeps,
  );
  if (notice) setQuotaNotice(rateLimit, notice, ctxRequest.get(ctx) ?? null);

  return { ok: true, rateLimit };
}

/**
 * GET /api/v1/decision と /api/v1/resources/{id}/decision の鍵つきの 1 回（2026-12-28）。Free の口座は、口座の
 * 1 日の無料枠を先に使い、使い切った後に月の枠から引く。Pro・Scale と、口座・プラン・枠が読めない時は、最初から月の枠。
 */
export async function applyDecisionRateLimit(ctx: AuthenticatedContext): ReturnType<typeof applyRateLimit> {
  const free = await consumeDailyFreeRateLimit(ctx.apiKeyId, ctx.plan);
  return typeof free === "object" ? { ok: true, rateLimit: free } : applyRateLimit(ctx, 1, free === "used_up");
}

/** applyDecisionRateLimit で枠を確保する authorizeApiRequest。 */
export async function authorizeDecisionRequest(request: Request): ReturnType<typeof authorizeApiRequest> {
  return authorizeWith(request, applyDecisionRateLimit);
}

export async function authorizeApiRequest(
  request: Request,
  units = 1,
): Promise<{ ok: true; ctx: AuthorizedContext } | { ok: false; error: NextResponse }> {
  return authorizeWith(request, (ctx) => applyRateLimit(ctx, units));
}

async function authorizeWith(
  request: Request,
  reserve: (ctx: AuthenticatedContext) => ReturnType<typeof applyRateLimit>,
): Promise<{ ok: true; ctx: AuthorizedContext } | { ok: false; error: NextResponse }> {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth;

  const limited = await reserve(auth.ctx);
  if (!limited.ok) return limited;

  return {
    ok: true,
    ctx: {
      apiKeyId: auth.ctx.apiKeyId,
      ownerId: auth.ctx.ownerId,
      plan: auth.ctx.plan,
      rateLimit: limited.rateLimit,
    },
  };
}

// 2026-08-15 (audit): credit back quota consumed by applyRateLimit()/
// authorizeApiRequest() when the caller's own downstream work then fails.
// Call from the `catch` branch, or from any other 5xx branch (for example a null result answered with 503),
// only after a reservation already succeeded.
export async function refundRateLimitUnits(
  ctx: AuthenticatedContext,
  units = 1,
  rateLimit?: RateLimitResult,
): Promise<void> {
  await refundRateLimit(
    ctx.apiKeyId,
    ctx.plan,
    units,
    rateLimit?.source,
    rateLimit?.prepaidCreditId,
    rateLimit?.dailyFree,
  );
  // 2026-12-16: 80% の通知を出した回の枠を戻し、使用量が閾値の下へ戻ったら印も戻す（次にまたいだ回で出す）。
  if (rateLimit) {
    const notice = quotaNoticeForResult(rateLimit);
    const mark = notice ? quotaNoticeMark(notice) : undefined;
    if (mark && rateLimit.usage - units < quotaNoticeThreshold(rateLimit.limit)) {
      clearQuotaNotice(rateLimit);
      forgetQuotaNoticeMemo(mark.level, ctx.apiKeyId, mark.period);
      try {
        await quotaNoticeDeps.releaseMark(mark.level, mark.accountId, mark.period);
      } catch (error) {
        logServerErrorSafe("quota_notice.release", error);
      }
    }
  }
}

export function withRateLimitHeaders(
  response: NextResponse,
  rateLimit: RateLimitResult,
): NextResponse {
  for (const [key, value] of Object.entries(rateLimitHeaders(rateLimit))) {
    response.headers.set(key, value);
  }
  for (const [key, value] of Object.entries(quotaNoticeHeaders(quotaNoticeForResult(rateLimit)))) {
    response.headers.set(key, value);
  }
  return response;
}
