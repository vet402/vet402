import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { parsePurchasesByDayDays, readPurchasesByDay } from "@/lib/observatory/purchases-by-day";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/observatory/purchases-by-day — vet402 purchase counts per UTC day and chain.
 * Key-less. Same attempts/settled/delivered definitions as GET /api/v1/observatory/state.
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-purchases-by-day:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const params = request.nextUrl.searchParams;
  const daysParsed = parsePurchasesByDayDays(params.get("days"));
  if (!daysParsed.ok) {
    return NextResponse.json({ error: daysParsed.error }, { status: 400, headers: perCaller });
  }

  const networkRaw = params.get("network");
  const networkParsed = parseListingNetworkQuery(networkRaw);
  if (!networkParsed.ok) {
    return NextResponse.json({ error: networkParsed.error }, { status: 400, headers: perCaller });
  }
  const filterNetwork = networkParsed.pickOpts.network ?? null;

  try {
    const body = await readPurchasesByDay(daysParsed.days, filterNetwork);
    if (!body) {
      return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
    }
    return NextResponse.json(body, {
      headers: {
        ...shared,
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
      },
    });
  } catch (error) {
    logServerErrorSafe("observatory_purchases_by_day", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);