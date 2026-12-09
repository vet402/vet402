import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { recordPaidClientUsage } from "@/lib/api/client-usage-keyed";
import { handlePriorityRetest } from "@/lib/observatory/priority-retest-intake";
import { PRIORITY_RETEST_ROUTE, priorityRetestPriceAtomic } from "@/lib/observatory/priority-retest";

/**
 * POST /api/v1/sellers/priority-retest (SAFE_PAY C3, opened 2026-12-07)
 * The paid priority re-measure: L0 within 1 hour of a paid request, then an L1 purchase tried on each hourly run for 24 hours.
 * A request closed as expired or refused is refunded by hand by the operator within 7 days (terms section 17).
 * x402 on Base USDC, exact, 5 USDC. Without PAYMENT-SIGNATURE it answers 402 with the terms.
 * The receiver and the payment checks are the ones /api/v1/paid/check uses.
 * The free re-measure request stays at https://vet402.com/sellers/plan.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 2026-12-09 オーナー決定「直るまで止める」: 監査で、直近に買った掲載では払っても L1 が買われない作りと分かった。
 * 直すまで支払いを受けずに 503 を返す（PAYMENT-SIGNATURE があっても settle しない）。直したらこの関所を外す。
 */
export const PRIORITY_RETEST_PAUSED = true;

export async function POST(request: NextRequest) {
  if (PRIORITY_RETEST_PAUSED) {
    return Response.json(
      {
        error: "priority_retest_paused",
        charged: false,
        message:
          "The paid priority re-measure is paused while vet402 fixes how it schedules the purchase. No payment is taken. The free re-measure request at https://vet402.com/sellers/plan stays open.",
      },
      { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "86400" } },
    );
  }
  const res = await handlePriorityRetest(request);
  // paid/check と同じ: 払われて受けた 200（X-Payment-Status: settled）だけ client_usage_paid_daily に足す。
  recordPaidClientUsage(request.headers, PRIORITY_RETEST_ROUTE, res, priorityRetestPriceAtomic());
  return res;
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
