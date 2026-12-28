import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import {
  consumeIpRateLimit,
  ipRateLimitHeaders,
  sharedCacheRateLimitHeaders,
} from "@/lib/api/ip-rate-limit";
import { settleExcludingVet402Side } from "@/lib/badge/receipt-badge";
import { getDb } from "@/lib/db/client";
import { getEndpointPurchases } from "@/lib/observatory/reader";
import { readRecordSides } from "@/lib/sellers/reader";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { UUID_RE } from "@/lib/validation/uuid";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { ENDPOINT_ID_MESSAGE, errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { getEndpoint } from "@/lib/resolve/lookup";
import { SHA256_HEX_RE } from "@/lib/ids/canonical";

/**
 * GET /api/v1/observatory/endpoints/{id}/purchases — the receipt, as data.
 *
 * Key-less ON PURPOSE (要件定義v2 2026-08-14 §2.1-1): the endpoint-level
 * settle-through record — n attempts, m settled, each settled row carrying
 * its on-chain tx hash — is the product's evidence layer, and evidence shown
 * only to paying callers is marketing, not measurement. Same reasoning as
 * /api/v1/accuracy, and the same guardrails: IP rate limit, CDN cache, facts
 * only (verdict strings from the closed vocabulary, no evaluative fields).
 *
 * Every row is returned including settle_failed — a seller whose payments
 * fail to settle is exactly what a counterparty needs to see, and hiding the
 * misses would turn the record into advertising.
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-purchases:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCallerHeaders = ipRateLimitHeaders(limited);
  const sharedHeaders = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCallerHeaders });
  }

  const { id: sent } = await params;
  if (!UUID_RE.test(sent) && !SHA256_HEX_RE.test(sent)) {
    return NextResponse.json(
      errorBody({ error: "invalid_endpoint_id", message: ENDPOINT_ID_MESSAGE }),
      { status: 400, headers: perCallerHeaders },
    );
  }

  try {
    // endpoint_id（sha256）は facts と同じ決め方で、同じ道の代表の 1 行に直す（endpoint_hash の索引）。uuid では読みを足さない。
    const id = UUID_RE.test(sent) ? sent : (await getEndpoint(sent))?.observatory_id;
    const result = id ? await getEndpointPurchases(id) : null;
    if (!id || !result) {
      return NextResponse.json(
        errorBody({ error: "endpoint_not_found", message: `No listing has this id. ${ENDPOINT_ID_MESSAGE}` }),
        { status: 404, headers: perCallerHeaders },
      );
    }

    // バッジと同じ分類と分母（列は消さず足す）。分類が読めなければ null（0 と言わない）。
    const db = getDb();
    const sides = db ? await readRecordSides(db, id).catch(() => null) : null;
    const excluding = sides ? settleExcludingVet402Side(result.attemptCount, result.settledCount, { count: sides.vet402Side, settled: sides.vet402SideSettled }) : null;

    return NextResponse.json(
      {
        ...result,
        vet402SideCount: sides ? sides.vet402Side : null,
        settledCountExcludingVet402Side: excluding ? excluding.settled : null,
        attemptCountExcludingVet402Side: excluding ? excluding.attempts : null,
        settleRatePctExcludingVet402Side: excluding ? excluding.ratePct : null,
        disclaimer:
          "Facts only: attempts, settlements and their on-chain receipts. settledCount is the transfer vet402 re-read on-chain; gatewayBatchTx is the Circle Gateway batch transaction of a settled row, with no separate transfer to the payee; deliveredCount is the subset whose paid request also answered HTTP 2xx other than 202 Accepted, with a non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1); inconclusiveCount is the paid attempts held rather than counted against the seller, split in inconclusiveByReason: settled4xx (settled, and the paid request answered 4xx), unsettled4xx (a 4xx other than 402 with no settlement receipt — a seller that validates the request before settling it lands here) and payerUnfunded (a 402 or 5xx while vet402's own Base payer wallet was out of USDC, 2026-09-13T00:00Z–2026-09-15T23:49Z). vet402 buys with no API key of the seller's and sends a POST body only when the seller declares one, so it cannot rule out that a 4xx was its own request to get wrong. inconclusiveSettledCount is the settled part. settledResultUnseenCount is the settled attempts whose result vet402 did not see (a 202 Accepted not fetched later and found complete with a result beyond status words, or no HTTP answer before vet402 stopped waiting); they are not counted against the seller. deliveryRatePct is deliveredCount over settledCount minus inconclusiveSettledCount minus settledResultUnseenCount — the settled attempts vet402 can actually judge. This is a record of what happened when vet402 paid this endpoint, not an endorsement or a prediction.",
        vet402SideNote:
          "settleRatePct is settledCount over attemptCount. settleRatePctExcludingVet402Side leaves out vet402SideCount, the paid attempts that failed on vet402's side, and is the rate the endpoint badge shows. The vet402 side fields are null when the classification could not be read.",
        settlementSourceNote:
          "settlementSource says who named the transaction: seller_claim is the seller's receipt, vet402_index is vet402's own index, circle_gateway is a Circle Gateway batch, vet402_lane_record is a copy of vet402's own Keeta lane test purchase or of a purchase in its public delivery ledger. vet402 re-reads the chain before it counts any of them as settled. latencyMs here and latency_ms in export.csv are the same column.",
        methodology: "https://vet402.com/observatory/methodology",
      },
      {
        headers: {
          ...sharedHeaders,
          // Purchases land at most daily (the L1 cron) — 10 min shared cache
          // keeps the CDN in front of scans without staling the record.
          "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
        },
      },
    );
  } catch (error) {
    logServerErrorSafe("observatory_purchases", error);
    return NextResponse.json(
      errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }),
      { status: 503, headers: perCallerHeaders },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
