import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { verifySellerRecordReceipt, verifyVerdictReceipt } from "@/lib/receipts/verdict-receipt";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { verifyPurchaseReceipt } from "@/lib/receipts/purchase-receipt";
import { getResponseSigningJwks } from "@/lib/signing/response-signature";
import { errorBody, RATE_LIMITED_MESSAGE } from "@/lib/api/error-body";

/**
 * POST /api/v1/receipts/verify
 * 判定レシートの EIP-191 署名を、鍵なしで確かめる。
 * 署名の検査は disputes と同じ verifyMessage（matchSignatureForm）で、
 * 復元に失敗した署名は invalid_signature に倒す。
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`receipts-verify:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(errorBody({ error: "invalid_json", message: "The body must be JSON. Send the receipt object as it was returned." }), { status: 400, headers: perCaller });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(errorBody({ error: "invalid_input", message: "The body must be one receipt object: the receipt from GET /api/v1/check (input_sha256, verdict, as_of, signer, signature), or one element of receipts from GET /api/v1/receipts?url=<https URL>." }), { status: 400, headers: perCaller });
  }
  const record = body as Record<string, unknown>;
  // 購入受領証（purchase_receipt.v1・Ed25519）は vet402-keys.json の鍵で確かめる。判定の受領証（EIP-191）とは別の形。
  if (record.kind === "purchase_receipt" || record.type === "purchase_receipt.v1") {
    const purchase = verifyPurchaseReceipt(record, getResponseSigningJwks());
    if (!purchase.ok && purchase.error === "invalid_input") {
      return NextResponse.json(errorBody({ error: "invalid_input", message: "The body must be one receipt object: the receipt from GET /api/v1/check (input_sha256, verdict, as_of, signer, signature), or one element of receipts from GET /api/v1/receipts?url=<https URL>." }), { status: 400, headers: perCaller });
    }
    return NextResponse.json(purchase, { status: 200, headers: perCaller });
  }
  const result =
    record.kind === "seller_record"
      ? await verifySellerRecordReceipt({
          record_sha256: record.record_sha256,
          host: record.host,
          as_of: record.as_of,
          signer: record.signer,
          signature: record.signature,
        })
      : await verifyVerdictReceipt({
          input_sha256: record.input_sha256,
          verdict: record.verdict,
          as_of: record.as_of,
          signer: record.signer,
          signature: record.signature,
        });
  if (!result.ok && result.error === "invalid_input") {
    return NextResponse.json(errorBody({ error: "invalid_input", message: "The body must be one receipt object: the receipt from GET /api/v1/check (input_sha256, verdict, as_of, signer, signature), or one element of receipts from GET /api/v1/receipts?url=<https URL>." }), { status: 400, headers: perCaller });
  }
  return NextResponse.json(result, { status: 200, headers: perCaller });
}
const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
