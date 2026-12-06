import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { paidCheckPriceAtomic, PAID_CHECK_ROUTE } from "@/lib/paid-check/config";
import { recordPaidClientUsage } from "@/lib/api/client-usage-keyed";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const res = await handlePaidCheck(request);
  // 2026-12-07: 払われて答えた 200 だけ、client の名前で client_usage_paid_daily に足す。
  // 決済の経路（受け取り・額・検証）は handlePaidCheck のまま。ここは応答のヘッダだけを読む。
  recordPaidClientUsage(request.headers, PAID_CHECK_ROUTE, res, paidCheckPriceAtomic());
  return res;
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
// HEAD answers like an unpaid GET (402 challenge or 503) and never settles a payment.
export const HEAD = headFromGet((request: NextRequest) => handlePaidCheck(request, {}, { ignorePayment: true }));