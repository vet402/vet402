import { NextRequest, NextResponse } from "next/server";
import { exportBusyResponse, rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getClientIp } from "@/lib/api/client-ip";
import { getPayPolicyCached } from "@/lib/delivery/cached";
import {
  DELIVERY_FEED_LICENSE,
  DELIVERY_FEED_LICENSE_URL,
  DELIVERY_FEED_RATE_PER_MIN,
} from "@/lib/delivery/sellers-feed";
import { parsePayPolicyQuery } from "@/lib/delivery/pay-policy-query";
import { DeliveryFeedExportBusy } from "@/lib/delivery/sellers-feed-cache";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * GET /api/v1/policy/pay-permissions.yml — 配達実績由来の pay 許可リスト（F14）。
 */

const RL_LIMIT = DELIVERY_FEED_RATE_PER_MIN;
const RL_WINDOW_MS = 60_000;
const ALLOWED_QUERY = ["network", "min_delivered", "max_amount_usd"] as const;

export const dynamic = "force-dynamic";
export const maxDuration = 50;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`delivery-policy:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    return NextResponse.json(
      { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" },
      { status, headers: perCaller },
    );
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], perCaller, { path: "/api/v1/policy/pay-permissions.yml", accepts: (q) => typeof parsePayPolicyQuery(q) !== "string" });
  if (badQuery) return badQuery;

  const parsed = parsePayPolicyQuery(request.nextUrl.searchParams);
  if (parsed === "invalid_network") {
    return NextResponse.json({ error: "invalid_network" }, { status: 400, headers: perCaller });
  }
  if (parsed === "invalid") {
    return NextResponse.json({ error: "invalid_query", allowed: [...ALLOWED_QUERY] }, { status: 400, headers: perCaller });
  }

  if (!getDb()) {
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }

  try {
    const { yaml, as_of: asOf } = await getPayPolicyCached(parsed);
    return new NextResponse(yaml, {
      status: 200,
      headers: {
        ...perCaller,
        "Content-Type": "text/yaml; charset=utf-8",
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        "x-robots-tag": "noindex",
        "x-vet402-license": DELIVERY_FEED_LICENSE,
        "x-vet402-retrieved-at": asOf,
        Link: [
          `<${DELIVERY_FEED_LICENSE_URL}>; rel="license"`,
          `<https://github.com/vet402/vet402/blob/main/docs/pay-permissions-policy.md>; rel="describedby"`,
        ].join(", "),
      },
    });
  } catch (error) {
    if (error instanceof DeliveryFeedExportBusy) return exportBusyResponse(error, perCaller);
    logServerErrorSafe("policy.pay_permissions_yml", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);