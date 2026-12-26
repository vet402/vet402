import { NextRequest } from "next/server";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { applyPaidCors, paidCorsOptionsResponse, withPaidCors } from "@/lib/api/paid-cors";
import { recordPaidClientUsage } from "@/lib/api/client-usage-keyed";
import { handlePriorityRetest, handlePriorityRetestStatus } from "@/lib/observatory/priority-retest-intake";
import { PRIORITY_RETEST_PAUSED, PRIORITY_RETEST_ROUTE, priorityRetestPriceAtomic } from "@/lib/observatory/priority-retest";

/**
 * POST /api/v1/sellers/priority-retest (SAFE_PAY C3, opened 2026-12-07)
 * The paid priority re-measure: L0 on the first hourly run after a paid request, then the L1 purchase tried on the hourly
 * runs after L0, for up to 24 hours. A request closed as expired or refused is refunded by hand by the operator within 7 days of the paid request
 * (terms section 17). x402 on Base USDC, exact. Without PAYMENT-SIGNATURE it answers 402 with the terms.
 * The receiver and the payment checks are the ones /api/v1/paid/check uses.
 * The free re-measure request stays at https://vet402.com/sellers/plan.
 *
 * GET /api/v1/sellers/priority-retest?id=<id> (2026-12-09): the status of one request, for whoever holds its id.
 * It works while the paid route is paused, so a past request can still be read.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 2026-12-09 オーナー決定「直るまで止める」: PRIORITY_RETEST_PAUSED（priority-retest-price.ts の 1 か所）が true の間は、
// 支払いを受けずに 503 を返す（PAYMENT-SIGNATURE があっても settle しない）。公開の文も同じ定数で切り替わる。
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
  return withPaidCors(request, async () => {
    const res = await handlePriorityRetest(request);
    // paid/check と同じ: 払われて受けた 200（X-Payment-Status: settled）だけ client_usage_paid_daily に足す。
    recordPaidClientUsage(request.headers, PRIORITY_RETEST_ROUTE, res, priorityRetestPriceAtomic());
    return res;
  });
}

export async function GET(request: NextRequest) {
  if (PRIORITY_RETEST_PAUSED) return handlePriorityRetestStatus(request);
  return withPaidCors(request, () => handlePriorityRetestStatus(request));
}

export const HEAD = headFromGet(GET);

const ALLOWED = ["GET", "POST", "HEAD", "OPTIONS"] as const;

export function OPTIONS() {
  if (PRIORITY_RETEST_PAUSED) {
    return new Response(null, { status: 405, headers: { Allow: "GET, POST, HEAD", "Cache-Control": "no-store" } });
  }
  return paidCorsOptionsResponse("GET, POST, HEAD, OPTIONS");
}

const methodNotAllowed = () =>
  PRIORITY_RETEST_PAUSED ? apiMethodNotAllowed(ALLOWED) : applyPaidCors(apiMethodNotAllowed(ALLOWED));
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
