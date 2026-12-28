/**
 * GET /api/v1/lookalike — earlier listings that may resemble a catalog URL (human review only).
 */
import { NextRequest } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getClientIp } from "@/lib/api/client-ip";
import {
  consumeIpRateLimit,
  ipRateLimitHeaders,
  sharedCacheRateLimitHeaders,
} from "@/lib/api/ip-rate-limit";
import { withNoindex } from "@/lib/api/public-read-robots";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { readLookalikeCandidates } from "@/lib/lookalike/reader";
import { signedJson } from "@/lib/signing/response-signature";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
const ALLOWED_QUERY = ["url"] as const;

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`lookalike:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return signedJson(request, errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], perCaller, { path: "/api/v1/lookalike", accepts: (q) => isHttpsAbsoluteUrl(q.get("url") ?? "") });
  if (badQuery) return badQuery;

  const urlRaw = request.nextUrl.searchParams.get("url");
  if (!urlRaw || !isHttpsAbsoluteUrl(urlRaw)) {
    return signedJson(request, errorBody({ error: "invalid_url", message: "url must be an absolute https URL. Example: ?url=https%3A%2F%2Fapi.exa.ai%2Fsearch" }), { status: 400, headers: perCaller });
  }

  if (!getDb()) {
    return signedJson(request, errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }

  try {
    const body = await readLookalikeCandidates(urlRaw);
    return signedJson(request, body, {
      headers: {
        ...shared,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    logServerErrorSafe("lookalike", error);
    return signedJson(request, errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);