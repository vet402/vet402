// /observatory/e/* の IP ごとの上限（2026-12-22 費用）。頁 1 枚が DB を 14〜17 回読むので、1 つの IP の大量の巡回を止める。
// 窓は 1 時間・300 回。人と検索エンジンの普段の量より広く、1 回の判定は DB の書き込み 1 回だけにする（窓を 2 つ持たない）。
// 先読みは別の枠で数える（/sellers・/payee と同じ考え方。クリックの枠を先読みで使い切らない）。
import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { isPrefetchRequest } from "@/lib/api/prefetch-request";
import { rateLimitPageHtml } from "@/lib/sellers/page-limit";

export const RECORD_PAGE_RL_LIMIT = 300;
export const RECORD_PAGE_RL_WINDOW_MS = 60 * 60_000;

export function isRecordPagePath(pathname: string): boolean {
  return pathname.startsWith("/observatory/e/");
}

/** 通ってよければ null、上限なら 429（枠の判定不能なら 503）の HTML 頁。 */
export async function recordPageRateLimitResponse(request: Request): Promise<NextResponse | null> {
  const ip = getClientIp(request) ?? "unknown";
  const bucket = isPrefetchRequest(request) ? "record-page-prefetch" : "record-page";
  const limited = await consumeIpRateLimit(`${bucket}:${ip}`, RECORD_PAGE_RL_LIMIT, RECORD_PAGE_RL_WINDOW_MS);
  if (limited.allowed) return null;
  const html = rateLimitPageHtml({
    waitSeconds: limited.retryAfter ?? 60,
    unavailable: limited.unavailable,
    path: new URL(request.url).pathname,
    tooManyLead: `This network has opened record pages more than ${RECORD_PAGE_RL_LIMIT} times in the last hour.`,
  });
  return new NextResponse(html, {
    status: limited.unavailable ? 503 : 429,
    headers: {
      ...ipRateLimitHeaders(limited),
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
