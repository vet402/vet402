import { NextRequest, NextResponse } from "next/server";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { applyPaidCors, paidCorsOptionsResponse, withPaidCors } from "@/lib/api/paid-cors";
import { getDb } from "@/lib/db/client";
import { handleFind } from "@/lib/find/find-handler";
import { readFindAlternatives } from "@/lib/find/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { withNoindex } from "@/lib/api/public-read-robots";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { notePaidFindUsage } from "@/lib/paid-find/usage";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const FIND_MIN_DELIVERED_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

function findWithStore(request: NextRequest): Promise<Response> {
  const db = getDb();
  if (!db) {
    return Promise.resolve(
      NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: withNoindex({ "Cache-Control": "no-store" }) }),
    );
  }
  return handleFind(request, {
    findAlternatives: (like, limit, ctx) =>
      readFindAlternatives(db, like, {
        limit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
  });
}

const ALLOWED = ["GET", "HEAD", "OPTIONS"] as const;

export async function GET(request: NextRequest) {
  return withPaidCors(request, async () => {
    const res = await handlePaidFind(request, { handleFind: (req) => findWithStore(req) });
    notePaidFindUsage(request.headers, res.status, res.headers.get("X-Payment-Status"));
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

// HEAD never settles. A payment header on HEAD is ignored.
export const HEAD = headFromGet((request: NextRequest) =>
  withPaidCors(request, () => handlePaidFind(request, {}, { ignorePayment: true })),
);
