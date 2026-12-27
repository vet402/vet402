// ============================================================
// 案2（2026-12-28）: src/proxy.ts から呼ぶ振り分け。
//
// next.config の rewrites でなく proxy で受ける理由: rewrites は問い合わせの文字列を行き先へそのまま渡し、
// 符号化した形の復号も、断る形の 400 も書けない。proxy は捨ててから先へ渡せる。
//
// 頁（307 で /check?url=…）へ送るのはブラウザの画面の移動だけ。見分け方は Sec-Fetch-Dest: document（ブラウザが付け、
// 頁の script からは書けない）と Accept の text/html。Accept だけでは分けられない: Claude Code の WebFetch は
// `text/markdown, text/html, */*` を送り、Sec-Fetch-* は送らない（2026-12-28 実測）。古いブラウザは文字の答えになる。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { urlPrefixRefusalText } from "./answer-refusal";
import { parseUrlPrefix } from "./parse";
import { URL_PREFIX_DROPPED_HEADER, URL_PREFIX_ROUTE_PATH, URL_PREFIX_TARGET_HEADER, urlPrefixTextHeaders } from "./headers";

export function isBrowserNavigation(headers: Pick<Headers, "get">): boolean {
  const accept = (headers.get("accept") ?? "").toLowerCase();
  return (headers.get("sec-fetch-dest") ?? "").trim().toLowerCase() === "document" && accept.includes("text/html");
}

/** null は「この形ではない」。 */
export function urlPrefixResponse(request: NextRequest): NextResponse | null {
  const target = parseUrlPrefix(request.nextUrl.pathname, request.nextUrl.search);
  if (!target) return null;
  if (target.kind === "refused") {
    const body = request.method === "HEAD" ? null : urlPrefixRefusalText(target.reason);
    return new NextResponse(body, { status: 400, headers: urlPrefixTextHeaders() });
  }
  // 行き先は必ず自分のサイトの道。調べる URL は値として渡すだけで、そこへは飛ばさない。
  const to = request.nextUrl.clone();
  to.search = "";
  if ((request.method === "GET" || request.method === "HEAD") && isBrowserNavigation(request.headers)) {
    to.pathname = "/check";
    to.searchParams.set("url", target.url);
    if (target.dropped) to.searchParams.set("dropped", "1");
    const headers = urlPrefixTextHeaders();
    delete headers["Content-Type"];
    return NextResponse.redirect(to, { status: 307, headers });
  }
  to.pathname = URL_PREFIX_ROUTE_PATH;
  const headers = new Headers(request.headers);
  headers.set(URL_PREFIX_TARGET_HEADER, target.url);
  if (target.dropped) headers.set(URL_PREFIX_DROPPED_HEADER, "1");
  else headers.delete(URL_PREFIX_DROPPED_HEADER);
  // next.config の Referrer-Policy は route のヘッダより勝つので、ここで付ける（打たれた文字を Referer に載せない）。
  return NextResponse.rewrite(to, { request: { headers }, headers: { "Referrer-Policy": "no-referrer" } });
}
