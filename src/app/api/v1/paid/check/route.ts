import { NextRequest } from "next/server";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { applyPaidCors, paidCorsOptionsResponse, withPaidCors } from "@/lib/api/paid-cors";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import { enrichPaidCheckResponse } from "@/lib/paid-check/enrich-response";
import { paidCheckPriceAtomic, PAID_CHECK_ROUTE } from "@/lib/paid-check/config";
import { recordPaidClientUsage } from "@/lib/api/client-usage-keyed";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED = ["GET", "HEAD", "OPTIONS"] as const;

export async function GET(request: NextRequest) {
  return withPaidCors(request, async () => {
    const settled = await handlePaidCheck(request, { paymentResolver: createPaidCheckChainResolver() });
    // 決済の経路は handlePaidCheck のまま。有料だけ seller の公開判定履歴を載せる。
    const res = await enrichPaidCheckResponse(settled, request);
    // 2026-12-07: 払われて答えた 200 だけ、client の名前で client_usage_paid_daily に足す。
    recordPaidClientUsage(request.headers, PAID_CHECK_ROUTE, res, paidCheckPriceAtomic());
    return res;
  });
}

export function OPTIONS() {
  return paidCorsOptionsResponse("GET, HEAD, OPTIONS");
}

const methodNotAllowed = () => applyPaidCors(apiMethodNotAllowed(ALLOWED));
export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

// HEAD answers like an unpaid GET (402 challenge or 503) and never settles a payment.
export const HEAD = headFromGet((request: NextRequest) =>
  withPaidCors(request, () => handlePaidCheck(request, {}, { ignorePayment: true })),
);