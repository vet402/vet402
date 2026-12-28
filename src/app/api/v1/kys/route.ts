import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getDb } from "@/lib/db/client";
import { buildKysResponse } from "@/lib/kys/build-response";
import { readKysSellerRecord } from "@/lib/kys/reader";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { hostOfText } from "@/lib/api/host-of-text";

/**
 * GET /api/v1/kys?host=
 * 1 ホストの公開記録を 1 つの JSON にまとめる（鍵なし・読むだけ）。
 * host の絞りは sellerHostResourceKeyWhere（lower(resource_key) の前置で x402_endpoints の pattern 索引を使う・schema.ts）。
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
const ALLOWED_QUERY = ["host"] as const;
const CACHE_CONTROL = "public, s-maxage=900, stale-while-revalidate=1800";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`kys:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    return NextResponse.json(
      errorBody({
        error: limited.unavailable ? "temporarily_unavailable" : "rate_limited",
        message: limited.unavailable ? RECORDS_UNREADABLE_MESSAGE : RATE_LIMITED_MESSAGE,
      }),
      { status, headers: perCaller },
    );
  }
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], perCaller, { path: "/api/v1/kys", accepts: (q) => hostOfText(q.get("host")) !== null });
  if (badQuery) return badQuery;
  const host = hostOfText(request.nextUrl.searchParams.get("host"));
  if (!host) {
    return NextResponse.json(errorBody({ error: "invalid_host", message: "host must be a host name such as api.exa.ai, or an https URL to take it from. Example: ?host=api.exa.ai" }), { status: 400, headers: perCaller });
  }
  const db = getDb();
  if (!db) return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  try {
    const record = await readKysSellerRecord(db, host);
    if (!record) {
      return NextResponse.json(errorBody({
          error: "not_in_catalog",
          message: `vet402 has no active listing for ${host}. This is not a verdict on the seller. To verify one URL before paying, call GET https://vet402.com/api/v1/check?url=<https URL>.`,
        }), { status: 404, headers: perCaller });
    }
    const body = await buildKysResponse(record);
    return NextResponse.json(body, {
      headers: {
        ...shared,
        "Cache-Control": CACHE_CONTROL,
        "x-robots-tag": "noindex",
        "x-vet402-retrieved-at": body.as_of,
      },
    });
  } catch (error) {
    logServerErrorSafe("kys", error);
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);