import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { operatorCiteLead } from "@/lib/operator";
import { readDeliveryByProtocol } from "@/lib/observatory/delivery-by-protocol";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/observatory/delivery-by-protocol: settled and delivered counts by protocol.
 * Key-less. Same cache and rate limit pattern as concentration and backtest.
 */

const RL_LIMIT = 12;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-delivery-by-protocol:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }
  try {
    const body = await readDeliveryByProtocol();
    if (!body) {
      return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
    }
    const cite = `${operatorCiteLead()} observatory delivery by protocol, retrieved ${body.retrievedAt}. https://vet402.com/api/v1/observatory/delivery-by-protocol`;
    return NextResponse.json(
      {
        ...body,
        license: "CC-BY-4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        cite,
      },
      { headers: { ...shared, "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200" } },
    );
  } catch (error) {
    logServerErrorSafe("observatory_delivery_by_protocol", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);