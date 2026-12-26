import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getCheckSellerCached } from "@/lib/api/check-seller-cache";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { endpointReceiptBadge, renderReceiptBadgeSvg } from "@/lib/badge/receipt-badge";
import { unreadReceiptBadgeResponse } from "@/lib/badge/unread-badge-response";
import { scheduleBadgeFetch } from "@/lib/badge/fetch-stats";
import {
  endpointIdFromRecordUrl,
  listingBadgeLocation,
  parseListingBadgeTarget,
} from "@/lib/badge/listing-badge";
import { mcpDeps } from "@/lib/mcp/deps";
import { httpsUrlValidationError } from "@/lib/mcp/schemas";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/badge/listing?url=<x402 listing URL>[&method=][&network=][&to=record]
 *
 * 2026-12-16: x402 の一覧・市場が、出品の URL だけで vet402 の受領証バッジを貼れる口。
 * 出品は /api/v1/check と同じ選び方（network を名乗らなければ Base を先に。celo・arc などを名乗ればその網の出品）。
 * 決まった出品の /api/badge/endpoint/<id>.svg（to=record なら記録の頁）へ 302 で送る。描画は既存のバッジのまま。
 * 決まらない URL は「まだ測っていない」バッジ（to=record なら /check の頁）。別の出品の判定へ落とさない。
 * 鍵なし・日の上限なし。CDN の窓は他のバッジと同じ（s-maxage=600）。
 */

// 2026-12-16 特命の決定: 一覧に載るバッジは鍵なし・回数の上限なしで無料。CDN（s-maxage=600）が大半を返すので、
// 元に届く分だけを IP ごとに毎分 600 で止める（乱用の歯止めで、値段の枠ではない。1 頁に出品が数百並ぶ一覧を通す）。
const BADGE_LIMIT = 600;
const BADGE_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

function notMeasured(): NextResponse {
  const svg = renderReceiptBadgeSvg(endpointReceiptBadge({ attemptCount: 0, settledCount: 0 }));
  return new NextResponse(svg, {
    headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=60" },
  });
}

function redirectTo(request: NextRequest, path: string, cache: string): NextResponse {
  const res = NextResponse.redirect(new URL(path, request.nextUrl.origin), 302);
  res.headers.set("cache-control", cache);
  return res;
}

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`badge-listing:${ip}`, BADGE_LIMIT, BADGE_WINDOW_MS);
  if (limited.unavailable) {
    // The shared store did not answer: this is vet402's outage. The embed says so in place of a broken image.
    if (request.nextUrl.searchParams.get("to") !== "record") return unreadReceiptBadgeResponse();
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: ipRateLimitHeaders(limited) });
  }
  if (!limited.allowed) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: ipRateLimitHeaders(limited) });
  }

  const sp = request.nextUrl.searchParams;
  const url = sp.get("url");
  const urlErr = url ? httpsUrlValidationError(url) : "url is required";
  if (!url || urlErr) {
    return NextResponse.json(
      { error: "invalid_url", message: urlErr ?? "url must be an absolute https URL of one x402 listing." },
      { status: 400 },
    );
  }
  const methodRaw = sp.get("method");
  if (methodRaw !== null && !/^[A-Za-z]{1,10}$/.test(methodRaw)) {
    return NextResponse.json({ error: "invalid_method", message: "method must be an HTTP method name such as GET or POST." }, { status: 400 });
  }
  const network = parseListingNetworkQuery(sp.get("network"));
  if (!network.ok) {
    return NextResponse.json(
      { error: "invalid_network", message: "network must be a CAIP-2 id or a published slug such as base, celo or arc." },
      { status: 400 },
    );
  }
  const target = parseListingBadgeTarget(sp.get("to"));
  if (!target) {
    return NextResponse.json({ error: "invalid_to", message: "to must be badge or record." }, { status: 400 });
  }
  const method = methodRaw ? methodRaw.toUpperCase() : null;

  let endpointId: string | null = null;
  try {
    const out = await getCheckSellerCached(mcpDeps(), {
      url,
      method: method ?? undefined,
      ...(network.pickOpts.network ? { network: network.pickOpts.network } : {}),
    });
    endpointId = endpointIdFromRecordUrl(out.record_url);
  } catch (error) {
    logServerErrorSafe("badge_listing", error);
    if (target === "badge") {
      scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
      return unreadReceiptBadgeResponse();
    }
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503 });
  }

  const location = listingBadgeLocation(target, endpointId, { url, method });
  if (location === null) {
    scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
    return notMeasured();
  }
  return redirectTo(request, location, endpointId ? "public, s-maxage=600, stale-while-revalidate=1200" : "public, max-age=60");
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
