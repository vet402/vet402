import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { authorizeProtectBridge } from "@/lib/protect/bridge-auth";
import { readProtectBridgeBody } from "@/lib/protect/bridge-body";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { bridgeErrorResponse } from "@/lib/protect/bridge-errors";
import { loadProtectBridgeJwks, protectBridgeWriteReady } from "@/lib/protect/bridge-ready";
import {
  headerIdempotencyMatches,
  orderOutcomeReportSchema,
  verifyOutcomeReportSignature,
} from "@/lib/protect/outcome-report";
import { insertProtectOutcome } from "@/lib/protect/outcomes-store";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function rateLimitWrite(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  return consumeIpRateLimit(`protect-bridge-write:${ip}`, BRIDGE.writeRateLimitPerMinute, 60_000);
}

export async function POST(request: NextRequest) {
  const raw = await readProtectBridgeBody(request);
  if (!raw.ok) {
    return bridgeErrorResponse(413, "E_PAYLOAD_TOO_LARGE", "Request body too large.");
  }
  if (!(await protectBridgeWriteReady())) {
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Protect bridge ingest is not configured.");
  }
  if (!authorizeProtectBridge(request)) {
    return bridgeErrorResponse(401, "E_UNAUTHORIZED", "Missing or invalid API key.");
  }
  const limited = await rateLimitWrite(request);
  const rlHeaders = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    const code = limited.unavailable ? "E_BRIDGE_UNAVAILABLE" : "E_RATE_LIMITED";
    const message = limited.unavailable ? "Rate limit store unavailable." : "Rate limit exceeded.";
    return bridgeErrorResponse(status, code, message, {
      ...rlHeaders,
      ...(limited.retryAfter ? { "Retry-After": String(limited.retryAfter) } : {}),
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.text) as unknown;
  } catch {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Malformed JSON body.");
  }
  const parsed = orderOutcomeReportSchema.safeParse(json);
  if (!parsed.success) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Schema validation failed.");
  }
  const report = parsed.data;
  const decidedMs = Date.parse(report.decidedAt);
  if (!Number.isFinite(decidedMs)) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Invalid decidedAt.");
  }
  const now = Date.now();
  if (decidedMs > now + 60_000) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "decidedAt must not be in the future.");
  }
  const maxAgeMs = BRIDGE.outboxMaxAgeHours * 3600 * 1000;
  if (now - decidedMs > maxAgeMs) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "decidedAt is older than the outbox retention window.");
  }
  const idempotencyHeader = request.headers.get("idempotency-key") ?? request.headers.get("Idempotency-Key");
  if (!headerIdempotencyMatches(report, idempotencyHeader)) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Idempotency-Key header must match body.idempotencyKey.");
  }
  const jwks = await loadProtectBridgeJwks();
  if (!jwks?.keys?.length || !verifyOutcomeReportSignature(report, jwks)) {
    return bridgeErrorResponse(401, "E_SIGNATURE", "Invalid outcome report signature.");
  }
  try {
    const result = await insertProtectOutcome(report);
    if (result.ok) {
      return Response.json(
        { accepted: true, replay: result.replay },
        { status: 200, headers: { "Cache-Control": "no-store", ...rlHeaders } },
      );
    }
    if (!result.ok && "conflict" in result && result.conflict) {
      return bridgeErrorResponse(409, "E_IDEMPOTENCY_CONFLICT", "Idempotency key reused with a different body.");
    }
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Database unavailable.");
  } catch (error) {
    logServerErrorSafe("protect-bridge.outcomes", error);
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Ingest failed.");
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(POST);