// ============================================================
// https://vet402.com/find/<仕事の言葉>（2026-12-28）。中身は GET /api/v1/find の handler をそのまま呼ぶ:
// 同じ毎分の枠（桶 find）・同じ数え方（rest:find）・同じ順位と判定。ここは JSON を文字に直すだけ。
// ============================================================
import { NextRequest } from "next/server";
import { GET as findGet } from "@/app/api/v1/find/route";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS, requestsPerMinute } from "@/lib/api/keyless-limits";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicReadOptionsResponse } from "@/lib/api/public-read-cors";
import { recordEntryCall } from "@/lib/kpi/entry-counts";
import { SHORT_FIND_UNAVAILABLE_TEXT, findJsonUrl, shortFindLimitText, shortFindText, type FindJson } from "@/lib/short-url/find-answer";
import { SHORT_URL_DROPPED_HEADER, SHORT_URL_TARGET_HEADER } from "@/lib/short-url/proxy";
import { shortUrlRefusalStatus, shortUrlRefusalText } from "@/lib/short-url/refusal";
import { retryAfterOf, shortBody, shortTargetOf, shortText } from "@/lib/short-url/response";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest): Promise<Response> {
  const { target, dropped } = shortTargetOf(request);
  if (target?.kind !== "find") {
    const reason = target?.kind === "refused" ? target.reason : "find_words";
    return shortText(shortUrlRefusalStatus(reason), shortUrlRefusalText(reason), null);
  }
  const headers = new Headers(request.headers);
  for (const name of ["cookie", SHORT_URL_TARGET_HEADER, SHORT_URL_DROPPED_HEADER]) headers.delete(name);
  const res = await findGet(new NextRequest(findJsonUrl(target.words), { headers }));
  if (res.status === 429) {
    const wait = retryAfterOf(res, 60);
    return shortText(429, shortFindLimitText(requestsPerMinute(RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS), wait), res.headers, { "Retry-After": String(wait) });
  }
  if (res.status === 400) return shortText(400, shortUrlRefusalText("find_words"), res.headers);
  const body = res.status === 200 ? await shortBody(res) : null;
  if (!body || !Array.isArray(body.alternatives)) return shortText(503, SHORT_FIND_UNAVAILABLE_TEXT, res.headers, { "Retry-After": "30" });
  // rest:find は /api/v1/find と合わせた数なので、この道の分だけ別に数える。HTML の頁ではないので、頁の閲覧の信号は来ない。
  recordEntryCall(request.headers, "url:find");
  return shortText(200, shortFindText(body as unknown as FindJson, target.words, dropped), res.headers);
}

export function OPTIONS() {
  return publicReadOptionsResponse();
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
