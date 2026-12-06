import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import {
  PRIORITY_RETEST_FREE_PATH,
  PRIORITY_RETEST_PRICED,
  verifyPriorityRetestPayment,
} from "@/lib/observatory/priority-retest";

/**
 * POST /api/v1/sellers/priority-retest (SAFE_PAY C3, 2026-12-06)
 * The paid priority re-measure: L0 within 1 hour and L1 within 24 hours of a paid request.
 * Closed: PRIORITY_RETEST_PRICED is false, so it answers 503 with priced false and the free request page.
 * Even when priced, it answers 501 payment_not_wired until a payment check exists. Nothing is stored here yet.
 */

const RL_LIMIT = 10;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`priority-retest:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const headers = ipRateLimitHeaders(limited);
  if (!limited.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  if (!PRIORITY_RETEST_PRICED) {
    return NextResponse.json(
      { priced: false, accepting: false, reason: "not_priced", free_request: PRIORITY_RETEST_FREE_PATH },
      { status: 503, headers },
    );
  }
  if (verifyPriorityRetestPayment === null) {
    return NextResponse.json({ priced: true, accepting: false, reason: "payment_not_wired" }, { status: 501, headers });
  }
  // The payment check and the insert into priority_retest_requests come with the owner-approved price.
  return NextResponse.json({ priced: true, accepting: false, reason: "payment_not_wired" }, { status: 501, headers });
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
