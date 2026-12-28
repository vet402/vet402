import { NextRequest } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getDb } from "@/lib/db/client";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { readPublicWallets, WALLETS_LICENSE } from "@/lib/wallets/public-wallets";

/**
 * GET /api/v1/wallets — vet402 が購入に使った財布の一覧（2026-11-30 A-W4）。鍵なし・読むだけ・署名つき。
 * 一覧は export.csv と同じ行を network と payer で数えた値（src/lib/wallets/public-wallets.ts）。残高は出さない。
 * /api/v1/wallets/{address}/score（財布のスコア）とは別の口で、動的な [address] の下には入らない。
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`wallets:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    const status = limited.unavailable ? 503 : 429;
    return signedJson(request, { error: limited.unavailable ? "temporarily_unavailable" : "rate_limited" }, { status, headers: perCaller });
  }
  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [], perCaller, { path: "/api/v1/wallets" });
  if (badQuery) return badQuery;

  const db = getDb();
  if (!db) return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });

  try {
    const body = await readPublicWallets(db);
    return signedJson(request, body, {
      headers: {
        ...perCaller,
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200",
        "x-vet402-license": WALLETS_LICENSE,
        "x-vet402-retrieved-at": body.as_of,
        Link: [
          '<https://creativecommons.org/licenses/by/4.0/>; rel="license"',
          '<https://vet402.com/wallets>; rel="describedby"',
        ].join(", "),
      },
    });
  } catch (error) {
    logServerErrorSafe("wallets.list", error);
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
