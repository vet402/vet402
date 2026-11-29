import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getDb } from "@/lib/db/client";
import { buildKysResponse } from "@/lib/kys/build-response";
import { parseKysHostQuery } from "@/lib/kys/host-query";
import { readKysSellerRecord } from "@/lib/kys/reader";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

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
      { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" },
      { status, headers: perCaller },
    );
  }
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], perCaller);
  if (badQuery) return badQuery;
  const host = parseKysHostQuery(request.nextUrl.searchParams.get("host"));
  if (!host) {
    return NextResponse.json({ error: "invalid_host" }, { status: 400, headers: perCaller });
  }
  const db = getDb();
  if (!db) return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  try {
    const record = await readKysSellerRecord(db, host);
    if (!record) {
      return NextResponse.json({ error: "not_in_catalog" }, { status: 404, headers: perCaller });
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
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);