import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { authorizeProtectBridge } from "@/lib/protect/bridge-auth";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { bridgeErrorResponse } from "@/lib/protect/bridge-errors";
import { buildSignedTrustScoreView } from "@/lib/protect/trust-view";
import { mcpDeps } from "@/lib/mcp/deps";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function rateLimitRead(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  return consumeIpRateLimit(`protect-bridge-read:${ip}`, BRIDGE.readRateLimitPerMinute, 60_000);
}

export async function GET(request: NextRequest) {
  if (!authorizeProtectBridge(request)) {
    return bridgeErrorResponse(401, "E_UNAUTHORIZED", "Missing or invalid API key.");
  }
  const limited = await rateLimitRead(request);
  const rlHeaders = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    // 枠の置き場が読めない時は、使いすぎ（429）でなく「いま答えられない」（503）。ほかの橋の口と同じ。
    const status = limited.unavailable ? 503 : 429;
    const code = limited.unavailable ? "E_BRIDGE_UNAVAILABLE" : "E_RATE_LIMITED";
    const message = limited.unavailable ? "Rate limit store unavailable." : "Rate limit exceeded.";
    return bridgeErrorResponse(status, code, message, {
      ...rlHeaders,
      ...(limited.retryAfter ? { "Retry-After": String(limited.retryAfter) } : {}),
    });
  }
  const url = new URL(request.url);
  const origin = url.searchParams.get("origin");
  if (!origin?.trim()) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Query parameter origin is required.");
  }
  const payTo = url.searchParams.get("payTo");
  const chain = url.searchParams.get("chain") ?? "eip155:8453";
  try {
    const view = await buildSignedTrustScoreView({ origin, payTo, chain }, mcpDeps());
    if (!view) {
      return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Trust view could not be built.");
    }
    return Response.json(view, { status: 200, headers: { "Cache-Control": "no-store", ...rlHeaders } });
  } catch (error) {
    logServerErrorSafe("protect-bridge.trust", error);
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Trust read failed.");
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);