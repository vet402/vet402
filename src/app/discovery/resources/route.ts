import { NextRequest, NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { exportBusyResponse } from "@/lib/api/export-guard";
import { DELIVERY_FEED_RATE_PER_MIN } from "@/lib/delivery/sellers-feed";
import { DeliveryFeedExportBusy } from "@/lib/delivery/sellers-feed-cache";
import { parseDiscoveryResourcesQuery } from "@/lib/discovery-api/query";
import { runDiscoveryResources } from "@/lib/discovery-api/resources";

export const dynamic = "force-dynamic";
export const maxDuration = 50;

const RL_WINDOW_MS = 60_000;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`delivery-sellers:${ip}`, DELIVERY_FEED_RATE_PER_MIN, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    return NextResponse.json(
      { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" },
      { status, headers: withNoindex({ ...perCaller, "Cache-Control": "no-store" }) },
    );
  }

  const parsed = parseDiscoveryResourcesQuery(request.nextUrl.searchParams);
  if (!parsed.ok) {
    return NextResponse.json(parsed.body, { status: parsed.status, headers: withNoindex({ ...perCaller, "Cache-Control": "no-store" }) });
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: "observatory_unavailable" },
      { status: 503, headers: withNoindex({ ...perCaller, "Cache-Control": "no-store" }) },
    );
  }

  try {
    const out = await runDiscoveryResources({
      limit: parsed.limit,
      offset: parsed.offset,
      filters: parsed.filters,
      ignored: parsed.ignored,
      db,
    });

    return NextResponse.json(out.body, {
      status: out.ok ? 200 : out.status,
      headers: withNoindex({ ...perCaller, "Cache-Control": "no-store" }),
    });
  } catch (error) {
    if (error instanceof DeliveryFeedExportBusy) {
      return exportBusyResponse(error, withNoindex({ ...perCaller, "Cache-Control": "no-store" }));
    }
    throw error;
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
