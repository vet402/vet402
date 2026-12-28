// /observatory/e/* の IP ごとの上限（2026-12-22 費用）。頁 1 枚が DB を 14〜17 回読むので、1 つの IP の大量の巡回を止める。
// 窓は 1 時間・300 回。人と検索エンジンの普段の量より広く、1 回の判定は DB の書き込み 1 回だけにする（窓を 2 つ持たない）。
// Next は proxy の前に先読みのヘッダを消すので、ここでは先読みを見分けられない。代わりに記録ページへの Link は
// 全部 prefetch={false}（tests/record-page-limit.test.ts）。一覧を流すだけで枠を使い切らない。
import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { rateLimitPageHtml } from "@/lib/sellers/page-limit";

export const RECORD_PAGE_RL_LIMIT = 300;
export const RECORD_PAGE_RL_WINDOW_MS = 60 * 60_000;

export function isRecordPagePath(pathname: string): boolean {
  // /md/ で始まる方は同じ記録の文字だけの版（src/app/md/observatory/e/[id]/route.ts）。同じ読みをするので同じ枠で数える。
  return pathname.startsWith("/observatory/e/") || pathname.startsWith("/md/observatory/e/");
}

/** 通ってよければ null、上限なら 429（枠の判定不能なら 503）の HTML 頁。asText は文字だけの版の相手。 */
export async function recordPageRateLimitResponse(request: Request, asText = false): Promise<NextResponse | null> {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`record-page:${ip}`, RECORD_PAGE_RL_LIMIT, RECORD_PAGE_RL_WINDOW_MS);
  if (limited.allowed) return null;
  if (asText) {
    const why = limited.unavailable
      ? "vet402 could not read its request counter just now."
      : `This network has opened record pages more than ${RECORD_PAGE_RL_LIMIT} times in the last hour.`;
    return new NextResponse(`NOT CHECKED. ${why} Try again in ${limited.retryAfter ?? 60} seconds.\n`, {
      status: limited.unavailable ? 503 : 429,
      headers: { ...ipRateLimitHeaders(limited), "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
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
