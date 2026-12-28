// 案2: proxy（src/lib/url-prefix/proxy.ts）と route（src/app/check/text/route.ts）の間の約束。
export const URL_PREFIX_ROUTE_PATH = "/check/text";
export const URL_PREFIX_TARGET_HEADER = "x-vet402-check-target";
export const URL_PREFIX_DROPPED_HEADER = "x-vet402-check-dropped";

/** 文字の答えと転送に付けるヘッダ。道は打った人の数だけあるので検索に載せず、共有のキャッシュにも置かない。 */
export function urlPrefixTextHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Vary: "Accept, Sec-Fetch-Dest",
  };
}
