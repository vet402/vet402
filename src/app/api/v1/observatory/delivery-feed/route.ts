import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import {
  buildDeliveryFeedNextUrl,
  DELIVERY_FEED_DEFINITIONS,
  decodeDeliveryFeedCursor,
  deliveryFeedQueryGuess,
  listDeliveryFeedPage,
  parseDeliveryFeedDelivery,
  parseDeliveryFeedLimit,
} from "@/lib/observatory/delivery-feed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/observatory/delivery-feed — settled 行の JSON 頁送り（delivery.csv と同じ列・同じ窓の上限）。
 * 鍵なし。DB は statement_timeout と IP 30 回/分。CSV export と違い export スロットは使わない。
 */

// 1 頁は最大 1000 行と小さいので、delivery.csv（6 回/分）とは別の鍵で 30 回/分。差分を追う機械が頁を送れる数。
const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
// 先頭（next が null）の頁が長く写しに残ると、追う側に新しい行が届かない。delivery.csv より短くする。
const CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=600";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-delivery-feed:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, ["after", "limit", "delivery"], perCaller, {
    path: "/api/v1/observatory/delivery-feed",
    guess: deliveryFeedQueryGuess,
    accepts: (q) =>
      (!q.has("after") || decodeDeliveryFeedCursor(q.get("after")!) !== null) &&
      parseDeliveryFeedLimit(q.get("limit")) !== "invalid" &&
      parseDeliveryFeedDelivery(q.get("delivery")) !== "invalid",
  });
  if (badQuery) return badQuery;

  const afterRaw = request.nextUrl.searchParams.get("after");
  let after = null;
  if (afterRaw !== null) {
    const decoded = decodeDeliveryFeedCursor(afterRaw);
    if (!decoded) {
      return NextResponse.json({ error: "invalid_after" }, { status: 400, headers: perCaller });
    }
    after = decoded;
  }

  const limitParsed = parseDeliveryFeedLimit(request.nextUrl.searchParams.get("limit"));
  if (limitParsed === "invalid") {
    return NextResponse.json({ error: "invalid_limit" }, { status: 400, headers: perCaller });
  }

  const deliveryParsed = parseDeliveryFeedDelivery(request.nextUrl.searchParams.get("delivery"));
  if (deliveryParsed === "invalid") {
    return NextResponse.json({ error: "invalid_delivery" }, { status: 400, headers: perCaller });
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }

  try {
    const retrievedAt = new Date().toISOString();
    const page = await listDeliveryFeedPage(db, {
      after,
      limit: limitParsed,
      delivery: deliveryParsed,
    });
    const nextUrl = buildDeliveryFeedNextUrl({
      next: page.next,
      limit: limitParsed,
      delivery: deliveryParsed,
    });
    const body: Record<string, unknown> = {
      items: page.items,
      next: page.next,
      next_url: nextUrl,
      retrievedAt,
      definitions: DELIVERY_FEED_DEFINITIONS,
      license: "CC-BY-4.0",
    };
    if (page.windowStart !== null) body.windowStart = page.windowStart;
    return NextResponse.json(body, {
      headers: {
        ...shared,
        "Cache-Control": CACHE_CONTROL,
        Link:
          '<https://creativecommons.org/licenses/by/4.0/>; rel="license", ' +
          '<https://vet402.com/observatory/methodology#delivery-values>; rel="describedby"',
      },
    });
  } catch (error) {
    logServerErrorSafe("observatory_delivery_feed", error);
    return NextResponse.json({ error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);