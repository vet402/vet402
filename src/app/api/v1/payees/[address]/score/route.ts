import { NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest, refundRateLimitUnits, withRateLimitHeaders } from "@/lib/api/guard";
import { isValidAddress } from "@/lib/chain/client";
import { persistPayeeScoreResult } from "@/lib/db/persistence";
import { scorePayeeWallet } from "@/lib/scoring/payee-engine";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { withScoreDeprecationBody, withScoreDeprecationHeaders } from "@/lib/api/score-deprecation";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";
import { errorBody } from "@/lib/api/error-body";

type RouteContext = { params: Promise<{ address: string }> };

export const maxDuration = 30;

/**
 * GET /api/v1/payees/{address}/score
 *
 * Buyer-side counterpart to /v1/wallets/{address}/score and
 * /v1/agents/{agentId}/score: those answer "should I accept payment from
 * this agent/wallet?" (seller-side screening); this answers "should my
 * agent pay this wallet?" (buyer-side screening before an x402 payment is
 * sent). Never 404s for an unfamiliar wallet — data-poor wallets still get
 * a 200 with `dataDepth: "thin"` so callers can weigh the score's
 * confidence themselves, mirroring the existing dataCoverage pattern.
 */
// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest, context: RouteContext) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;

  const { address } = await context.params;
  if (!isValidAddress(address)) {
    return NextResponse.json(errorBody({ error: "invalid_wallet_address", message: "address must be a 0x address with 40 hex characters. Example: 0x1111111111111111111111111111111111111111" }), { status: 400 });
  }

  try {
    const result = await scorePayeeWallet(address);
    // Same fire-and-forget pattern as the wallet/agent score routes: payee
    // queries must land in trust_events so external API-key usage of the
    // buyer-side endpoint stays measurable (it gates feature C's go/no-go).
    void persistPayeeScoreResult(auth.ctx.apiKeyId, result).catch((error) =>
      logServerErrorSafe("persist_payee_score", error),
    );
    // 2026-09-29: 非推奨を応答そのものに載せる（値は変えない・score-deprecation.ts）。
    return withScoreDeprecationHeaders(
      withRateLimitHeaders(NextResponse.json(withScoreDeprecationBody(result)), auth.ctx.rateLimit),
    );
  } catch (error) {
    logServerErrorSafe("score_payee", error);
    // 2026-08-15 (audit): see agents/[agentId]/score for rationale.
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return NextResponse.json(errorBody({ error: "scoring_unavailable", message: "vet402 could not read the chain data for this score. No unit was charged. Send the same request again in 30 seconds." }), { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:payee-score", handleGET);

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
