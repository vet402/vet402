import { NextRequest } from "next/server";
import { findQueryRoute, handleFind } from "@/lib/find/find-handler";
import { readFindAlternatives } from "@/lib/find/reads";
import { readFindUntested } from "@/lib/mcp/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { recordClientUsage } from "@/lib/api/client-usage";
import { recordRefusedResponse } from "@/lib/kpi/entry-counts";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import { freeFindQueryKeys } from "@/lib/find/find-discovery-query";
import { queryFault } from "@/lib/api/query-fault";
import { findParamHint } from "@/lib/front-door/param-hint";
import { signedJson } from "@/lib/signing/response-signature";
import { withNoindex } from "@/lib/api/public-read-robots";
import { NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const FIND_MIN_DELIVERED_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

export async function GET(request: NextRequest) {
  const res = await answerFind(request);
  recordRefusedResponse(request.headers, "rest:find", res);
  return res;
}

async function answerFind(request: NextRequest): Promise<Response> {
  const gate = await publicRateLimit(request, "find", RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
  if (!gate.ok) {
    const headers = new Headers(gate.response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(gate.response.body, { status: gate.response.status, headers });
  }
  // 引数の名前の間違い（query= や category= だけを送った）は、読む前に正しい名前を返す。値は見ない。
  const hint = findParamHint(request.nextUrl.searchParams);
  if (hint) {
    const allowed = freeFindQueryKeys(request.nextUrl.searchParams);
    const { not_read, call } = queryFault(request.nextUrl.searchParams, allowed, findQueryRoute(request.nextUrl.searchParams));
    return signedJson(
      request,
      {
        error: "invalid_query",
        allowed,
        ...(not_read ? { not_read } : {}),
        ...(call ? { call } : {}),
        ...hint,
        message: hint.hint,
        documentation: "https://vet402.com/docs/api#endpoints",
      },
      { status: 400, headers: withNoindex({ ...gate.headers, "Cache-Control": "no-store" }) },
    );
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: withNoindex({ "Cache-Control": "no-store" }) },
    );
  }
  const res = await handleFind(request, {
    findAlternatives: (like, limit, ctx) =>
      readFindAlternatives(db, like, {
        limit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: ctx?.windowDays ?? FIND_WINDOW_DAYS,
        ...ctx,
      }),
    findUntested: (like, ctx) => readFindUntested(db, like, ctx),
  }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  // 鍵なしの 200 だけ rest:find。client は recordClientUsage（応答の後・失敗は捨てる）。429/400/503 は数えない。
  if (res.status === 200) recordClientUsage(request.headers, "rest:find");
  const headers = new Headers(res.headers);
  const rateHeaders = res.status === 200 ? gate.cacheHeaders : gate.headers;
  for (const [k, v] of Object.entries(rateHeaders)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
