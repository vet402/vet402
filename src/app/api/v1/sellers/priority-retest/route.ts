import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { recordPaidClientUsage } from "@/lib/api/client-usage-keyed";
import { handlePriorityRetest } from "@/lib/observatory/priority-retest-intake";
import { PRIORITY_RETEST_ROUTE, priorityRetestPriceAtomic } from "@/lib/observatory/priority-retest";

/**
 * POST /api/v1/sellers/priority-retest (SAFE_PAY C3, opened 2026-12-07)
 * The paid priority re-measure: L0 within 1 hour and L1 within 24 hours of a paid request.
 * x402 on Base USDC, exact, 5 USDC. Without PAYMENT-SIGNATURE it answers 402 with the terms.
 * The receiver and the payment checks are the ones /api/v1/paid/check uses.
 * The free re-measure request stays at https://vet402.com/sellers/plan.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const res = await handlePriorityRetest(request);
  // paid/check と同じ: 払われて受けた 200（X-Payment-Status: settled）だけ client_usage_paid_daily に足す。
  recordPaidClientUsage(request.headers, PRIORITY_RETEST_ROUTE, res, priorityRetestPriceAtomic());
  return res;
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
