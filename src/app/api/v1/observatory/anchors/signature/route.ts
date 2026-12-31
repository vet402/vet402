import { NextRequest } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getDb } from "@/lib/db/client";
import { dailyRecordKeyCoversDay, getDailyRecordPublicKeys, readDailyRecordSignature } from "@/lib/signing/daily-record";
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
    return signedJson(request, { error: "rate_limited" }, { status: 429, headers: perCaller });
  }
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, ["day"], perCaller, { path: null });
  if (badQuery) return badQuery;
  const day = request.nextUrl.searchParams.get("day") ?? "";
  if (!DAY_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return signedJson(request, { error: "invalid_day", message: "day is required. Use YYYY-MM-DD." }, { status: 400, headers: perCaller });
  }
  const db = getDb();
  if (!db) {
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
  try {
    const row = await readDailyRecordSignature(db, day);
    if (row === null || row === "missing_table") {
      return signedJson(request, { error: "not_signed", day }, { status: 404, headers: { ...perCaller, "Cache-Control": "no-store" } });
    }
    const pubKeys = getDailyRecordPublicKeys().filter((k) => k.kid === row.kid && dailyRecordKeyCoversDay(k, day));
    const publicKeyUrl = pubKeys.length > 0 ? `${SITE}/.well-known/vet402-daily-record-keys.json` : `${SITE}/.well-known/vet402-daily-record-keys.json`;
    return signedJson(
      request,
      {
        day,
        message: row.message,
        alg: row.alg,
        kid: row.kid,
        signature: row.signature,
        signed_at: row.signed_at,
        public_key_url: publicKeyUrl,
      },
      {
        status: 200,
        headers: { ...shared, "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200" },
      },
    );
  } catch (error) {
    logServerErrorSafe("observatory_anchors_signature", error);
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);