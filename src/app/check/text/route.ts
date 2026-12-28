// ============================================================
// https://vet402.com/https://host/path の文字の答え（案2・2026-12-28）。
//
// proxy（src/lib/url-prefix/proxy.ts）が道から URL を取り出し、問い合わせの文字列などを捨ててからここへ渡す。
// 中身は GET /api/v1/check の handler をそのまま呼ぶ: 同じ毎分の枠・同じ 1 日の無料枠・同じ名簿・同じ 60 秒のキャッシュ。
// Next は rewrite の後も、route の request.url に打たれたままの URL（問い合わせの文字列つき）を入れる（2026-12-28 next start で実測）。
// だからここでは request.url と request.nextUrl を読まない。読むのは proxy が捨てた後に付けたヘッダだけ。
// ここは JSON を文字に直すだけ。支払いのヘッダは渡す前に落とすので、この道で払われることは無い。
// 無料枠を超えた時の 402 の本文とヘッダは外へ出さず、429 と文字で返す。
// ============================================================
import { NextRequest } from "next/server";
import { URL_PREFIX_USAGE_ROUTE } from "@/lib/api/client-usage";
import { KEY_STATUS_HEADER, handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS, requestsPerMinute } from "@/lib/api/keyless-limits";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { applyPublicReadCors, publicReadOptionsResponse } from "@/lib/api/public-read-cors";
import { readBodyCapped } from "@/lib/net/read-capped";
import {
  URL_PREFIX_UNAVAILABLE_TEXT,
  secondsToUtcMidnight,
  urlPrefixAnswerText,
  urlPrefixDailyLimitText,
  urlPrefixMinuteLimitText,
} from "@/lib/url-prefix/answer";
import { urlPrefixRefusalText } from "@/lib/url-prefix/answer-refusal";
import { URL_PREFIX_DROPPED_HEADER, URL_PREFIX_TARGET_HEADER, urlPrefixTextHeaders } from "@/lib/url-prefix/headers";
import { parseUrlPrefix } from "@/lib/url-prefix/parse";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** /api/v1/check の応答から写すヘッダ。支払いと署名のヘッダは写さない（本文が違う）。 */
const COPIED_HEADERS = ["RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "RateLimit-Policy", KEY_STATUS_HEADER] as const;

/** /api/v1/check の本文の上限。自分の handler の答えだが、上限なしの読みは足さない（tests/audit-inputs-external-reads.test.ts）。 */
const CHECK_BODY_MAX_BYTES = 1024 * 1024;

function parseBody(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function text(status: number, body: string, from: Headers | null, extra: Record<string, string> = {}): Response {
  const headers = new Headers({ ...urlPrefixTextHeaders(), ...extra });
  for (const name of COPIED_HEADERS) {
    const v = from?.get(name);
    if (v) headers.set(name, v);
  }
  return applyPublicReadCors(new Response(body, { status, headers }));
}

/** 同じ呼び手の /api/v1/check の要求。支払いと、中身に要らないヘッダは持ち込まない。 */
function checkRequest(request: NextRequest, url: string): NextRequest {
  const headers = new Headers(request.headers);
  for (const name of ["payment-signature", "x-payment", "cookie", URL_PREFIX_TARGET_HEADER, URL_PREFIX_DROPPED_HEADER]) {
    headers.delete(name);
  }
  if ((headers.get("authorization") ?? "").trimStart().startsWith("Payment ")) headers.delete("authorization");
  return new NextRequest(checkApiUrl(url), { headers });
}

export async function GET(request: NextRequest): Promise<Response> {
  // ヘッダは呼び手も直に付けられるので、proxy と同じ関数でもう一度読む。
  const target = parseUrlPrefix(`/${request.headers.get(URL_PREFIX_TARGET_HEADER) ?? "https:"}`);
  if (!target || target.kind === "refused") {
    return text(400, urlPrefixRefusalText(target ? target.reason : "invalid"), null);
  }
  const dropped = target.dropped || request.headers.get(URL_PREFIX_DROPPED_HEADER) === "1";
  const res = await handleKeylessCheckRoute(checkRequest(request, target.url), URL_PREFIX_USAGE_ROUTE, undefined, "rest:check");
  const body = parseBody(await readBodyCapped(res, CHECK_BODY_MAX_BYTES)) as
    | (Partial<CheckJson> & { error?: unknown; limit?: unknown; get_key_url?: unknown })
    | null;
  if (res.status === 200 && body) return text(200, urlPrefixAnswerText(body as CheckJson, target.url, dropped), res.headers);
  if (body?.error === "keyless_daily_limit" && typeof body.limit === "number" && typeof body.get_key_url === "string") {
    const now = new Date();
    return text(429, urlPrefixDailyLimitText(body.limit, body.get_key_url, now), res.headers, {
      "Retry-After": String(secondsToUtcMidnight(now)),
    });
  }
  if (res.status === 429) {
    const wait = Math.max(1, Number(res.headers.get("Retry-After")) || 60);
    return text(429, urlPrefixMinuteLimitText(requestsPerMinute(RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS), wait), res.headers, {
      "Retry-After": String(wait),
    });
  }
  if (res.status === 400) return text(400, urlPrefixRefusalText("invalid"), res.headers);
  return text(503, URL_PREFIX_UNAVAILABLE_TEXT, res.headers, { "Retry-After": "60" });
}

export function OPTIONS() {
  return publicReadOptionsResponse();
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
