import { NextRequest } from "next/server";
import { exportBusyResponse, rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getClientIp } from "@/lib/api/client-ip";
import { signedJson } from "@/lib/signing/response-signature";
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
 * GET /api/v1/policy/intent.json — FluxA 風意図審査用 JSON（F14）。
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
    return signedJson(
      request,
      { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" },
      { status, headers: perCaller },
    );
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], perCaller, { path: "/api/v1/policy/intent.json", accepts: (q) => typeof parsePayPolicyQuery(q) !== "string" });
  if (badQuery) return badQuery;

  const parsed = parsePayPolicyQuery(request.nextUrl.searchParams);
  if (parsed === "invalid_network") {
    return signedJson(request, { error: "invalid_network" }, { status: 400, headers: perCaller });
  }
  if (parsed === "invalid") {
    return signedJson(request, { error: "invalid_query", allowed: [...ALLOWED_QUERY] }, { status: 400, headers: perCaller });
  }

  if (!getDb()) {
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }

  try {
    const { intent, as_of } = await getPayPolicyCached(parsed);
    return signedJson(request, intent, {
      headers: {
        ...perCaller,
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        "x-robots-tag": "noindex",
        "x-vet402-license": DELIVERY_FEED_LICENSE,
        "x-vet402-retrieved-at": as_of,
        Link: [
          `<${DELIVERY_FEED_LICENSE_URL}>; rel="license"`,
          `<https://github.com/vet402/vet402/blob/main/docs/pay-permissions-policy.md>; rel="describedby"`,
        ].join(", "),
      },
    });
  } catch (error) {
    if (error instanceof DeliveryFeedExportBusy) return exportBusyResponse(error, perCaller);
    logServerErrorSafe("policy.intent_json", error);
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);