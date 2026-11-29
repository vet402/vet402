import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { listObservatoryChanges } from "@/lib/observatory/changes-feed";
import { withNoindex } from "@/lib/api/public-read-robots";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-changes:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const since = request.nextUrl.searchParams.get("since");
  if (since !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(since)) {
    return NextResponse.json({ error: "invalid_since" }, { status: 400, headers: perCaller });
  }
  const host = request.nextUrl.searchParams.get("host");
  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Number(limitParam) : undefined;
  if (limitParam !== null && (!Number.isFinite(limit) || limit! < 1)) {
    return NextResponse.json({ error: "invalid_limit" }, { status: 400, headers: perCaller });
  }

  try {
    const changes = await listObservatoryChanges({ since, host, limit });
    return NextResponse.json({ changes }, { headers: shared });
  } catch (error) {
    logServerErrorSafe("observatory_changes", error);
    return NextResponse.json({ error: "changes_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);