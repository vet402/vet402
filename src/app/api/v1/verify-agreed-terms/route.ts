import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { AgreedTermsInvalidInput, verifyAgreedTermsCapture } from "@/lib/protect/agreed-terms/verify";
import { protectAgreedTermsEnabled } from "@/lib/protect/config";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const RL_LIMIT = 120;
const RL_WINDOW_MS = 60_000;
/** Same 64 KiB cap as MCP, presign, and protect-bridge POST bodies. */
export const VERIFY_AGREED_TERMS_MAX_BODY_BYTES = 64 * 1024;

async function readBodyCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > VERIFY_AGREED_TERMS_MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > VERIFY_AGREED_TERMS_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL = /^[0-9]+$/;

const bodySchema = z
  .object({
    agreed_terms: z
      .object({
        type: z.literal("agreed_terms.v1"),
        message: z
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
          .strict(),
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

export async function POST(request: NextRequest) {
  // Flag first: with the flag off this route answers without consuming the IP limit, so it never reads the DB.
  if (!protectAgreedTermsEnabled()) {
    return NextResponse.json(
      { error: "agreed_terms_disabled" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const gate = await publicRateLimit(request, "verify-agreed-terms", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;

  const raw = await readBodyCapped(request);
  if (raw === null) {
    return NextResponse.json(
      { error: "payload_too_large" },
      { status: 413, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(raw) as unknown;
  } catch {
    return NextResponse.json(
      { error: "invalid_json" },
      { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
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
    return NextResponse.json(result, {
      status: 200,
      headers: { ...gate.headers, "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AgreedTermsInvalidInput) {
      return NextResponse.json(
        { error: "invalid_request", retryable: false },
        { status: 400, headers: { ...gate.headers, "Cache-Control": "no-store" } },
      );
    }
    logServerErrorSafe("verify-agreed-terms", error);
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: { ...gate.headers, "Cache-Control": "no-store" } },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;