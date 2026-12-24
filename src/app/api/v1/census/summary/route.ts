import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { stampNoindex, withNoindex } from "@/lib/api/public-read-robots";
import { getCensusSummary, type CensusWindow } from "@/lib/settlements/census";
import { toCaip2 } from "@/lib/observatory/chains";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// §9.1: GET /api/v1/census/summary?chain=&window=7d|30d
// 生値（raw）と実需（real = wash_flag none。self_deal / circular / test / measurement を除く）を同じ応答で両方返す。混ぜない（§7.2）。
export const dynamic = "force-dynamic";
export const maxDuration = 30;
// 1 回の集計が約 15〜20 秒かかる（2026-12-24 実測・約 700 万行）。CDN は 5 分で取り直し、その間は前の答えを返す（取り直しに失敗し続けても最長 1 時間）。
// 答えの時刻は retrievedAt に載る。

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "census", 60);
  if (!gate.ok) return stampNoindex(gate.response);
  const params = request.nextUrl.searchParams;
  const windowRaw = params.get("window") ?? "30d";
  if (windowRaw !== "7d" && windowRaw !== "30d") {
    return NextResponse.json({ error: "invalid_window" }, { status: 400, headers: withNoindex(gate.headers) });
  }
  const chainRaw = params.get("chain");
  const chain = chainRaw ? toCaip2(chainRaw) : null;
  if (chainRaw && (!chain || chain.length > 64)) {
    return NextResponse.json({ error: "invalid_chain" }, { status: 400, headers: withNoindex(gate.headers) });
  }
  try {
    const summary = await getCensusSummary(chain, windowRaw as CensusWindow);
    return NextResponse.json(summary, { headers: withNoindex({ ...gate.cacheHeaders, "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=3600" }) });
  } catch (error) {
    logServerErrorSafe("census.summary", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: withNoindex(gate.headers) });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
