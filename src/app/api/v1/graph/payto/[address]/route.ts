import { NextRequest, NextResponse } from "next/server";
import { authorizeApiRequest, refundRateLimitUnits, withRateLimitHeaders } from "@/lib/api/guard";
import { computePayToGraph } from "@/lib/scoring/graph";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

/**
 * GET /api/v1/graph/payto/{address} — payToグラフ v0（キー付き）。
 * 隣接の事実のみ（src/lib/scoring/graph.ts 冒頭）。推論はしない。
 */
export const maxDuration = 15;

type RouteContext = { params: Promise<{ address: string }> };
const ADDR_RE = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest, context: RouteContext) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;
  const { address } = await context.params;
  if (!ADDR_RE.test(address)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }
  try {
    const graph = await computePayToGraph(address);
    if (!graph) {
      // 2026-12-12 監査 F-01: 枠を消費した後の 503 は枠を返す。
      void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
      return NextResponse.json({ error: "graph_unavailable" }, { status: 503 });
    }
    return withRateLimitHeaders(NextResponse.json(graph), auth.ctx.rateLimit);
  } catch (error) {
    logServerErrorSafe("payto_graph", error);
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return NextResponse.json({ error: "graph_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:graph-payto", handleGET);

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
