import { NextRequest, NextResponse } from "next/server";
import {
  applyRateLimit,
  authenticateApiRequest,
  withRateLimitHeaders,
} from "@/lib/api/guard";
import { parseAgentId } from "@/lib/chain/client";
import { getScoreHistory } from "@/lib/db/persistence";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { billingPlanIdFromAuth, historyApiAllowed } from "@/lib/billing/plans";
import { planUpgradeRequiredBody } from "@/lib/billing/seller-watch-upgrade";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

type RouteContext = { params: Promise<{ agentId: string }> };

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest, context: RouteContext) {
  const { agentId: agentIdParam } = await context.params;
  const agentId = parseAgentId(agentIdParam);
  if (agentId === null) {
    return NextResponse.json({ error: "invalid_agent_id" }, { status: 400 });
  }

  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  if (!historyApiAllowed(billingPlanIdFromAuth(auth.ctx.plan))) {
    return NextResponse.json(planUpgradeRequiredBody(), { status: 403 });
  }

  const limited = await applyRateLimit(auth.ctx, 1);
  if (!limited.ok) return limited.error;

  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Math.min(100, Math.max(1, Number(limitParam) || 20)) : 20;

  const history = await getScoreHistory(auth.ctx.apiKeyId, agentId, limit);

  return withRateLimitHeaders(
    NextResponse.json({
      agentId: agentId.toString(),
      history,
    }),
    limited.rateLimit,
  );
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:agent-history", handleGET);

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
