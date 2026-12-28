import { NextRequest } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { readPublicStats } from "@/lib/stats/public-stats";

/**
 * GET /api/v1/stats/public — 利用の数字（2026-11-30 A-L6）。鍵なし・読むだけ・署名つき。
 * 数え方は src/lib/stats/public-stats.ts。頁は /stats。
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "stats-public", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [], gate.headers, { path: "/api/v1/stats/public" });
  if (badQuery) return badQuery;

  const db = getDb();
  if (!db) return signedJson(request, { error: "temporarily_unavailable" }, { status: 503, headers: { ...gate.headers, "cache-control": "no-store" } });

  try {
    const body = await readPublicStats(db);
    return signedJson(request, body, {
      headers: {
        ...gate.headers,
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
        "x-vet402-license": body.license,
        "x-vet402-retrieved-at": body.as_of,
        Link: ['<https://creativecommons.org/licenses/by/4.0/>; rel="license"', '<https://vet402.com/stats>; rel="describedby"'].join(", "),
      },
    });
  } catch (error) {
    logServerErrorSafe("stats.public", error);
    return signedJson(request, { error: "temporarily_unavailable" }, { status: 503, headers: { ...gate.headers, "cache-control": "no-store" } });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
