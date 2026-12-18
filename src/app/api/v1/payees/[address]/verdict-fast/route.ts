import { NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest, refundRateLimitUnits, withRateLimitHeaders } from "@/lib/api/guard";
import { isValidAddress } from "@/lib/chain/client";
import { peekPayeeScoreCache } from "@/lib/scoring/payee-engine";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { withScoreDeprecationBody, withScoreDeprecationHeaders } from "@/lib/api/score-deprecation";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

/**
 * GET /api/v1/payees/{address}/verdict-fast — verify-at-settle 高速面（C6）。
 *
 * 契約は1行:「**絶対に計算しない**」。エンジンが自信を持って固定した
 * キャッシュ判定があればそれを、無ければ `cache_cold` を正直に返す。
 * facilitator / 決済ミドルウェアが決済フロー内で呼ぶ想定で、応答時間は
 * ハンドラ内でキャッシュ読み1回＋JSON化のみ（実測はテストが固定）。
 *
 * fail-closed の解釈は呼び手に属する: SpendGuard 系の呼び手は
 * 非 ALLOW（cache_cold 含む）を「支払わない」と読む。ウォームは通常の
 * GET /api/v1/payees/{address}/score を非同期で叩けばよい（同キャッシュ）。
 * degraded / partial な判定はそもそもキャッシュに固定されない
 * （payee-engine の cache.set 条件）ので、この面から出る判定は常に
 * エンジンの確信済みのものだけ——速さのために質を落とさない。
 */
export const maxDuration = 10;

type RouteContext = { params: Promise<{ address: string }> };

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest, context: RouteContext) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;

  const { address } = await context.params;
  if (!isValidAddress(address)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }

  try {
    const started = process.hrtime.bigint();
    const cached = peekPayeeScoreCache(address);
    const handlerMicros = Number(process.hrtime.bigint() - started) / 1000;

    if (!cached) {
      return withScoreDeprecationHeaders(withRateLimitHeaders(
        NextResponse.json(
          withScoreDeprecationBody({
            status: "cache_cold",
            recommendation: null,
            warmVia: `/api/v1/payees/${address}/score`,
            note: "This surface never computes. Treat cache_cold as not-ALLOW (fail closed) and warm asynchronously.",
            handlerMicros,
          }),
          { headers: { "Cache-Control": "no-store" } },
        ),
        auth.ctx.rateLimit,
      ));
    }
    return withScoreDeprecationHeaders(withRateLimitHeaders(
      NextResponse.json(
        withScoreDeprecationBody({
          status: "hit",
          recommendation: cached.recommendation,
          score: cached.score,
          cacheExpiresAt: cached.cacheExpiresAt,
          handlerMicros,
        }),
        { headers: { "Cache-Control": "no-store" } },
      ),
      auth.ctx.rateLimit,
    ));
  } catch (error) {
    logServerErrorSafe("verdict_fast", error);
    // 2026-12-12 監査 F-01: 枠を消費した後の 503 は枠を返す（payees/[address]/score と同じ規約）。
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return NextResponse.json({ error: "verdict_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:payee-verdict-fast", handleGET);

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
