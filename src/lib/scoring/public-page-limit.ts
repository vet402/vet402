// 鍵なしの公開スコア頁（/payee/*・/agent/*）。/sellers と同じ proxy 入口で IP 枠を掛ける（2026-11-20 監査 R3）。
import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { isMalformedPayeePath } from "@/lib/payee/invalid-address-page";
import { rateLimitPageHtml } from "@/lib/sellers/page-limit";
import { isPrefetchRequest, PREFETCH_RL_LIMIT } from "@/lib/api/prefetch-request";

export const PUBLIC_SCORE_RL_LIMIT = 10;
export const PUBLIC_SCORE_RL_WINDOW_MS = 60_000;
/** 先読みの別枠の上限（共通の定義は src/lib/api/prefetch-request.ts）。 */
export const PUBLIC_SCORE_PREFETCH_RL_LIMIT = PREFETCH_RL_LIMIT;

/** Next のリンク先読み・RSC 先読みか（判定は src/lib/api/prefetch-request.ts）。 */
export const isPublicScorePrefetch = isPrefetchRequest;

/** 採点頁の path か（API の /api/v1/payees は含まない）。 */
export function isPublicScorePagePath(pathname: string): boolean {
  if (isMalformedPayeePath(pathname)) return false;
  return (
    pathname === "/payee" ||
    pathname.startsWith("/payee/") ||
    pathname === "/agent" ||
    pathname.startsWith("/agent/")
  );
}

/** 通ってよければ null、上限なら 429（枠の判定不能なら 503）の HTML 頁。 */
export async function publicScoreRateLimitResponse(request: Request): Promise<NextResponse | null> {
  const prefetch = isPublicScorePrefetch(request);
  const ip = getClientIp(request) ?? "unknown";
  const limit = prefetch ? PUBLIC_SCORE_PREFETCH_RL_LIMIT : PUBLIC_SCORE_RL_LIMIT;
  const limited = await consumeIpRateLimit(
    prefetch ? `public-score-prefetch:${ip}` : `public-score-page:${ip}`,
    limit,
    PUBLIC_SCORE_RL_WINDOW_MS,
  );
  if (limited.allowed) return null;
  const wait = limited.retryAfter ?? 60;
  let path = "/";
  try {
    path = new URL(request.url).pathname;
  } catch {
    // 相対 URL など
  }
  const tooManyLead =
    "This network has opened payee or agent score pages more than " + limit + " times in the last minute.";
  return new NextResponse(
    rateLimitPageHtml({ waitSeconds: wait, unavailable: limited.unavailable, path, tooManyLead }),
    {
      status: limited.unavailable ? 503 : 429,
      headers: {
        ...ipRateLimitHeaders(limited),
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    },
  );
}