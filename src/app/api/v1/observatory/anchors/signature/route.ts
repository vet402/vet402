import { NextRequest } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getDb } from "@/lib/db/client";
import { readDailyRecordSignature } from "@/lib/signing/daily-record";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * GET /api/v1/observatory/anchors/signature?day=YYYY-MM-DD — その日の台帳行の ML-DSA-65 署名（2026-12-31）。
 */
const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SITE = "https://vet402.com";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-anchors-signature:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  const shared = sharedCacheRateLimitHeaders(limited);
  if (!limited.allowed) {
    return signedJson(request, errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, ["day"], perCaller, { path: null });
  if (badQuery) return badQuery;
  const day = request.nextUrl.searchParams.get("day") ?? "";
  if (!DAY_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return signedJson(request, errorBody({ error: "invalid_day", message: "day must be a UTC date as YYYY-MM-DD. Example: /api/v1/observatory/anchors/signature?day=2026-12-31" }), { status: 400, headers: perCaller });
  }
  const db = getDb();
  if (!db) {
    return signedJson(request, errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
  try {
    const row = await readDailyRecordSignature(db, day);
    if (row === null || row === "missing_table") {
      return signedJson(request, errorBody({ error: "not_signed", day, message: "This day has no ML-DSA-65 signature. GET /api/v1/observatory/anchors lists the days vet402 has sealed." }), { status: 404, headers: { ...perCaller, "Cache-Control": "no-store" } });
    }
    return signedJson(
      request,
      {
        day,
        message: row.message,
        alg: row.alg,
        kid: row.kid,
        signature: row.signature,
        signed_at: row.signed_at,
        public_key_url: `${SITE}/.well-known/vet402-daily-record-keys.json`,
      },
      {
        status: 200,
        headers: { ...shared, "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200" },
      },
    );
  } catch (error) {
    logServerErrorSafe("observatory_anchors_signature", error);
    return signedJson(request, errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
