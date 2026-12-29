import { NextRequest, NextResponse } from "next/server";
import { isSellersPath, sellersRateLimitResponse } from "@/lib/sellers/page-limit";
import { isPublicScorePagePath, publicScoreRateLimitResponse } from "@/lib/scoring/public-page-limit";
import { isRecordPagePath, recordPageRateLimitResponse } from "@/lib/observatory/record-page-limit";
import { invalidPayeeAddressHtml, isMalformedPayeePath } from "@/lib/payee/invalid-address-page";
import { wantsDocsJson } from "@/lib/docs/docs-index";
import { urlPrefixResponse } from "@/lib/url-prefix/proxy";
import { shortUrlResponse } from "@/lib/short-url/proxy";
import { prefersMarkdown } from "@/lib/front-door/accept";
import { NO_TEXT_VERSION_TEXT } from "@/lib/front-door/not-found-text";
import { ENTRY_PATH, isMdOfPageWithoutMd, markdownPathFor, namedRecordMarkdownPath, NEGOTIATED_HEADER, TEXT_ONLY_PAGES } from "@/lib/front-door/paths";
import { isToolRead } from "@/lib/front-door/tool-reader";
import { SITE_URL } from "@/lib/site-url";

const isDev = process.env.NODE_ENV !== "production";

// Per-request nonce-based CSP for script-src (replaces 'unsafe-inline').
// Next.js's own RSC hydration bootstrap script picks up this nonce
// automatically once it's present in the outgoing CSP header; custom inline
// scripts (e.g. JSON-LD in src/app/faq and src/app/blog/[slug]) read the
// nonce via `headers()` in a Server Component and set it explicitly.
//
// Nonces must be unique per request, so any route that renders an inline
// <script> (including the framework's own bootstrap script) must be
// dynamically rendered — see src/app/layout.tsx.
function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function proxy(request: NextRequest) {
  // /https://host/path（2026-12-28）: 短い判定の文字か /check?url= の頁へ。それ以外の道は null で素通りする。
  const urlPrefix = urlPrefixResponse(request);
  if (urlPrefix) return urlPrefix;
  // /find/<仕事の言葉> と /tx/<網>/<取引>（2026-12-28）: 文字の route へ。それ以外の道は null。
  const shortUrl = shortUrlResponse(request);
  if (shortUrl) return shortUrl;
  // 2026-12-28: 文字だけの版がある頁を、text/markdown を名指しした相手と道具（src/lib/front-door/tool-reader.ts）には文字で返す。
  // ブラウザ・検索の巡回・カードの取得の答えは、この先で今までどおり HTML を作る。
  if (request.method === "GET" || request.method === "HEAD") {
    const path = request.nextUrl.pathname;
    const wantsText = prefersMarkdown(request.headers.get("accept")) || isToolRead(request.headers);
    const markdownPath = namedRecordMarkdownPath(path) ?? (wantsText ? markdownPathFor(path) : null);
    if (markdownPath) {
      const limited = isRecordPagePath(path)
        ? await recordPageRateLimitResponse(request, true)
        : isSellersPath(path)
          ? await sellersRateLimitResponse(request, true)
          : null;
      if (limited) return limited;
      const to = request.nextUrl.clone();
      to.pathname = markdownPath;
      to.search = "";
      const forwarded = new Headers(request.headers);
      forwarded.set(NEGOTIATED_HEADER, "1");
      return NextResponse.rewrite(to, { request: { headers: forwarded } });
    }
    if (Object.hasOwn(TEXT_ONLY_PAGES, path)) {
      const to = request.nextUrl.clone();
      to.pathname = TEXT_ONLY_PAGES[path]!;
      return NextResponse.redirect(to, 307);
    }
    if (isMdOfPageWithoutMd(path)) {
      return new NextResponse(NO_TEXT_VERSION_TEXT, {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
      });
    }
  }
  // /docs is HTML only when Accept includes text/html. Other clients keep the 308.
  // A 308 from this proxy drops the body (Next replaces it with the Location path).
  const docsPath = request.nextUrl.pathname;
  if ((docsPath === "/docs" || docsPath === "/docs/") && wantsDocsJson(request.headers.get("accept"))) {
    const url = request.nextUrl.clone();
    url.pathname = "/docs/json-redirect";
    return NextResponse.rewrite(url);
  }
  // 形の違う /payee/:address は、頁を描き始める前に 404 の HTML を返す。
  // 頁の notFound() はステータスを 404 にできるが、本文はフライトデータに残り、
  // スクリプト無しでは案内が出ない（A-15）。
  if (isMalformedPayeePath(request.nextUrl.pathname)) {
    return new NextResponse(invalidPayeeAddressHtml(), {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  }
  // /sellers（鍵なしの公開面）: IP ごとの上限を超えたら頁を描かずに 429 を返す（src/lib/sellers/page-limit.ts）。
  if (isSellersPath(request.nextUrl.pathname)) {
    const limited = await sellersRateLimitResponse(request);
    if (limited) return limited;
  }
  // 鍵なしの /payee/*・/agent/* 採点頁: 10 回/分/IP（監査 R3 whitehat-01）。
  if (isPublicScorePagePath(request.nextUrl.pathname)) {
    const limited = await publicScoreRateLimitResponse(request);
    if (limited) return limited;
  }
  // /observatory/e/*: 300 回/時/IP（2026-12-22 費用。1 つの IP が 1 日に約 18,000 頁を読んだ）。
  if (isRecordPagePath(request.nextUrl.pathname)) {
    const limited = await recordPageRateLimitResponse(request);
    if (limited) return limited;
  }
  const nonce = generateNonce();

  const cspDirectives = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data:`,
    `font-src 'self' data:`,
    // connect-src 'self': サイト利用件数は first-party の POST /api/v1/site-events（2026-11-09）。
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    `frame-src 'none'`,
    `frame-ancestors 'none'`,
    `form-action 'self'`,
    `base-uri 'self'`,
    `object-src 'none'`,
  ];
  const contentSecurityPolicy = cspDirectives.join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);
  // OPTIONS に頁は無い。無い道の答えを、Accept に関係なく文字の route（404）に決めさせる。
  if (request.method === "OPTIONS") requestHeaders.set("accept", "*/*");

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  // ホームの文字だけの版の場所（RFC 8288）。HTML を読まずにヘッダだけで着ける。
  if (request.nextUrl.pathname === "/") response.headers.set("Link", `<${SITE_URL}${ENTRY_PATH}>; rel="alternate"; type="text/markdown"`);

  return response;
}

export const config = {
  matcher: "/:path*",
};
