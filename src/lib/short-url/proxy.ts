// ============================================================
// 覚えやすい URL の振り分け（2026-12-28）。src/proxy.ts から呼ぶ。守りは先頭 URL（src/lib/url-prefix/proxy.ts）と同じ:
// 道をここで解いて、読めた物だけをヘッダに入れて文字の route へ渡す。問い合わせの文字列は捨て、捨てた事だけを伝える。
// /find と /tx の下に頁は無いので、ブラウザにも同じ文字を返す。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { urlPrefixTextHeaders } from "@/lib/url-prefix/headers";
import { parseShortUrl, shortUrlPathOf } from "./parse";
import { shortUrlRefusalStatus, shortUrlRefusalText } from "./refusal";

export const SHORT_URL_ROUTES = { find: "/short/find", tx: "/short/tx" } as const;
export const SHORT_URL_TARGET_HEADER = "x-vet402-short-target";
export const SHORT_URL_DROPPED_HEADER = "x-vet402-short-dropped";

/** null は「この形ではない」。 */
export function shortUrlResponse(request: NextRequest): NextResponse | null {
  const target = parseShortUrl(request.nextUrl.pathname);
  if (!target) return null;
  if (target.kind === "refused") {
    const body = request.method === "HEAD" ? null : shortUrlRefusalText(target.reason);
    return new NextResponse(body, { status: shortUrlRefusalStatus(target.reason), headers: urlPrefixTextHeaders() });
  }
  const to = request.nextUrl.clone();
  const dropped = to.search.length > 1;
  to.search = "";
  to.pathname = SHORT_URL_ROUTES[target.kind];
  const headers = new Headers(request.headers);
  headers.set(SHORT_URL_TARGET_HEADER, shortUrlPathOf(target));
  if (dropped) headers.set(SHORT_URL_DROPPED_HEADER, "1");
  else headers.delete(SHORT_URL_DROPPED_HEADER);
  // next.config の Referrer-Policy は route のヘッダより勝つので、ここで付ける（先頭 URL と同じ）。
  return NextResponse.rewrite(to, { request: { headers }, headers: { "Referrer-Policy": "no-referrer" } });
}
