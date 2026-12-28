import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { AgreedTermsInvalidInput, verifyAgreedTermsCapture } from "@/lib/protect/agreed-terms/verify";
import { authorizeProtectBridge } from "@/lib/protect/bridge-auth";
import { readProtectBridgeBody } from "@/lib/protect/bridge-body";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { bridgeErrorResponse } from "@/lib/protect/bridge-errors";
import { protectAgreedTermsBridgeReady } from "@/lib/protect/bridge-ready";
import { protectAgreedTermsEnabled } from "@/lib/protect/config";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody } from "@/lib/api/error-body";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL = /^[0-9]+$/;

const agreedTermsMessageSchema = z
  .object({
    paymentInfoHash: z.string().regex(HEX32),
    price: z.string().regex(DECIMAL),
    declarationHash: z.string().regex(HEX32),
    deadline: z.string().regex(DECIMAL),
    buyerAgent: z.string().regex(EVM_ADDR),
    sellerAgreementKey: z.string().regex(EVM_ADDR),
    quoteRef: z.string().regex(HEX32),
    chainId: z.string().regex(DECIMAL),
  })
  .strict();

const evaluateBodySchema = z
  .object({
    agreed_terms: z
      .object({
        type: z.literal("agreed_terms.v1"),
        message: agreedTermsMessageSchema,
        buyer_signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
        seller_signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
      })
      .strict(),
    capture_amount_base: z.string().regex(DECIMAL),
    payment_info_max_amount_base: z.string().regex(DECIMAL),
    payment_info_hash: z.string().regex(HEX32).optional(),
    chain_id: z.string().regex(DECIMAL).optional(),
  })
  .strict();

async function rateLimitRead(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  return consumeIpRateLimit(`protect-bridge-agreed-eval:${ip}`, BRIDGE.readRateLimitPerMinute, 60_000);
}

export async function POST(request: NextRequest) {
  if (!protectAgreedTermsEnabled()) {
    return NextResponse.json(
      errorBody({
        error: "not_enabled",
        message: "This route is off on vet402.com. Sending the request again gives the same answer. To verify a seller before paying, call GET https://vet402.com/api/v1/check?url=<https URL>.",
        retry: false,
      }),
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!authorizeProtectBridge(request)) {
    return bridgeErrorResponse(401, "E_UNAUTHORIZED", "Missing or invalid API key.");
  }
  const raw = await readProtectBridgeBody(request);
  if (!raw.ok) {
    return bridgeErrorResponse(413, "E_PAYLOAD_TOO_LARGE", "Request body too large.");
  }
  if (!(await protectAgreedTermsBridgeReady())) {
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "AgreedTerms evaluate signing keys are unavailable.");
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
    const result = await verifyAgreedTermsCapture({
      terms: body.agreed_terms,
      capture_amount_base: BigInt(body.capture_amount_base),
      payment_info_max_amount_base: BigInt(body.payment_info_max_amount_base),
      payment_info_hash: body.payment_info_hash,
      chain_id: body.chain_id,
      now_unix: Math.floor(Date.now() / 1000),
    });
    return Response.json(
      { type: "agreed_terms_evaluate.v1", ...result },
      { status: 200, headers: { "Cache-Control": "no-store", ...rlHeaders } },
    );
  } catch (error) {
    if (error instanceof AgreedTermsInvalidInput) {
      return bridgeErrorResponse(400, "E_BAD_REQUEST", "Schema validation failed.");
    }
    logServerErrorSafe("protect-bridge.agreed-terms-evaluate", error);
    return bridgeErrorResponse(503, "E_BRIDGE_UNAVAILABLE", "Evaluate failed.");
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;