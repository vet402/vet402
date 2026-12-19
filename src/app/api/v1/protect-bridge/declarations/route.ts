import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { authorizeProtectBridge } from "@/lib/protect/bridge-auth";
import { readProtectBridgeBody } from "@/lib/protect/bridge-body";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { bridgeErrorResponse } from "@/lib/protect/bridge-errors";
import { loadProtectBridgeJwks, protectDeclarationV2BridgeReady } from "@/lib/protect/bridge-ready";
import {
  validateDeclarationAcceptanceBounds,
  validateRegisteredJsonSchemaSha,
} from "@/lib/protect/declaration-acceptance-v2";
import {
  headerIdempotencyMatchesDeclaration,
  protectDeclarationRegistrationSchema,
  protectRegistrationValidationFromZod,
  verifyDeclarationRegistrationSignature,
} from "@/lib/protect/declaration-registration";
import { registrationJsonSchemaSubsetError } from "@/lib/protect/json-schema-validate";
import { insertProtectDeclarationRegistration } from "@/lib/protect/declarations-store";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function rateLimitWrite(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  return consumeIpRateLimit(`protect-bridge-declarations:${ip}`, BRIDGE.writeRateLimitPerMinute, 60_000);
}

export async function POST(request: NextRequest) {
  const raw = await readProtectBridgeBody(request);
  if (!raw.ok) {
    return bridgeErrorResponse(413, "E_PAYLOAD_TOO_LARGE", "Request body too large.");
  }
  if (!(await protectDeclarationV2BridgeReady())) {
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Declaration v2 ingest is not enabled.");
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
  const parsed = protectDeclarationRegistrationSchema.safeParse(json);
  if (!parsed.success) {
    const err = protectRegistrationValidationFromZod(parsed.error);
    return bridgeErrorResponse(400, err.code, err.message);
  }
  const report = parsed.data;
  const schemaSubsetErr = registrationJsonSchemaSubsetError(report.jsonSchema);
  if (schemaSubsetErr) {
    return bridgeErrorResponse(400, "E_INVALID_DECLARATION", schemaSubsetErr);
  }
  const bounds = validateDeclarationAcceptanceBounds(report.acceptance);
  if (bounds) {
    return bridgeErrorResponse(400, bounds.code, bounds.message);
  }
  const shaErr = validateRegisteredJsonSchemaSha(report.acceptance, report.jsonSchema);
  if (shaErr) {
    return bridgeErrorResponse(400, shaErr.code, shaErr.message);
  }
  const idempotencyHeader = request.headers.get("idempotency-key") ?? request.headers.get("Idempotency-Key");
  if (!headerIdempotencyMatchesDeclaration(report, idempotencyHeader)) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Idempotency-Key header must match body.idempotencyKey.");
  }
  const jwks = await loadProtectBridgeJwks();
  if (!jwks?.keys?.length || !verifyDeclarationRegistrationSignature(report, jwks)) {
    return bridgeErrorResponse(401, "E_SIGNATURE", "Invalid declaration registration signature.");
  }
  try {
    const result = await insertProtectDeclarationRegistration(report);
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
    logServerErrorSafe("protect-bridge.declarations", error);
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Ingest failed.");
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;