// /api の 404 の本文のうち、道で決まる欄（2026-12-28 に 1 か所へ）。無い道と、旗が閉じている口（price-reference）が同じ物を返す:
// 本文が違うと、閉じている口が在ることが分かってしまう。
import type { NextRequest } from "next/server";
import { SITE_URL } from "@/lib/site-url";
import { didYouMean, safeApiPath } from "./did-you-mean";
import { ENTRY_PATH } from "./paths";

export function apiNotFoundFields(request: NextRequest) {
  return {
    // Capped, and a segment that is not a plain word (a key, an address, a URL) reads {value}.
    path: safeApiPath(request.nextUrl.pathname),
    message:
      "No API route matches this path. See the documented endpoints at /docs/api, or the machine-readable schema at /openapi.yaml.",
    documentation: `${SITE_URL}/docs/api`,
    schema: `${SITE_URL}/openapi.yaml`,
    did_you_mean: didYouMean(request.nextUrl.pathname, request.method),
    start: `${SITE_URL}${ENTRY_PATH}`,
  };
}
