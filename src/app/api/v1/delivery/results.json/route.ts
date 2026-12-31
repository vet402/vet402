import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { DELIVERY_RESULTS_LICENSE, deliveryResultsApiBody, readDeliveryResults } from "@/lib/delivery/delivery-results";
import { DELIVERY_FEED_RATE_PER_MIN } from "@/lib/delivery/sellers-feed";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * GET /api/v1/delivery/results.json — fixed 30-day delivery share by seller host (2026-12-31).
 * Key-less. Same read function as /delivery/results.
 */

const RL_LIMIT = DELIVERY_FEED_RATE_PER_MIN;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";
export const maxDuration = 50;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`delivery-results:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    return NextResponse.json(
      { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" },
      { status, headers: perCaller },
    );
  }

  if (!getDb()) {
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }

  try {
    const body = deliveryResultsApiBody(await readDeliveryResults());
    return NextResponse.json(body, {
      headers: {
        ...shared,
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        "x-robots-tag": "noindex",
        Link: `<${DELIVERY_RESULTS_LICENSE.license_url}>; rel="license"`,
        "x-vet402-retrieved-at": body.retrieved_at,
      },
    });
  } catch (error) {
    logServerErrorSafe("delivery.results", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);