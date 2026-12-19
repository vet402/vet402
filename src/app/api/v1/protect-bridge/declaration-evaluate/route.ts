import { NextRequest } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { authorizeProtectBridge } from "@/lib/protect/bridge-auth";
import { readProtectBridgeBody } from "@/lib/protect/bridge-body";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { bridgeErrorResponse } from "@/lib/protect/bridge-errors";
import { protectDeclarationV2BridgeReady } from "@/lib/protect/bridge-ready";
import {
  evaluateDeclarationAcceptanceRules,
  noAcceptanceFailWithoutProof,
} from "@/lib/protect/declaration-acceptance-v2";
import { loadProtectDeclarationRegistration } from "@/lib/protect/declarations-store";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

const evaluateBodySchema = z
  .object({
    origin: z.string().min(1).max(253),
    declarationHash: z.string().regex(HEX32),
    observedAt: z.number().int().min(0),
    responseBytes: z.number().int().min(0),
    bodyJson: z.unknown().nullable(),
    hasBodyRevealProof: z.boolean(),
    zktls: z.object({ latencyMs: z.number().int().min(0) }).nullable(),
  })
  .strict();

async function rateLimitRead(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  return consumeIpRateLimit(`protect-bridge-decl-eval:${ip}`, BRIDGE.readRateLimitPerMinute, 60_000);
}

export async function POST(request: NextRequest) {
  const raw = await readProtectBridgeBody(request);
  if (!raw.ok) {
    return bridgeErrorResponse(413, "E_PAYLOAD_TOO_LARGE", "Request body too large.");
  }
  if (!(await protectDeclarationV2BridgeReady())) {
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Declaration v2 evaluate is not enabled.");
  }
  if (!authorizeProtectBridge(request)) {
    return bridgeErrorResponse(401, "E_UNAUTHORIZED", "Missing or invalid API key.");
  }
  const limited = await rateLimitRead(request);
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
  const parsed = evaluateBodySchema.safeParse(json);
  if (!parsed.success) {
    return bridgeErrorResponse(400, "E_BAD_REQUEST", "Schema validation failed.");
  }
  const body = parsed.data;
  try {
    const reg = await loadProtectDeclarationRegistration(body.origin, body.declarationHash);
    if (!reg) {
      return bridgeErrorResponse(404, "E_BAD_REQUEST", "No declaration registration for origin and declarationHash.");
    }
    const violations = evaluateDeclarationAcceptanceRules({
      acceptance: reg.acceptance,
      jsonSchema: reg.jsonSchema,
      observedAt: body.observedAt,
      responseBytes: body.responseBytes,
      bodyJson: body.bodyJson,
      zktls: body.zktls,
    });
    const m92Ok = noAcceptanceFailWithoutProof({
      violations,
      hasBodyRevealProof: body.hasBodyRevealProof,
      hasZktlsProof: body.zktls !== null,
    });
    if (!m92Ok) {
      return bridgeErrorResponse(400, "E_BAD_REQUEST", "M92 NoAcceptanceFailWithoutProof violated.");
    }
    return Response.json(
      {
        type: "declaration_evaluate.v1",
        violations,
        pass: violations.length === 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store", ...rlHeaders } },
    );
  } catch (error) {
    logServerErrorSafe("protect-bridge.declaration-evaluate", error);
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Evaluate failed.");
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;