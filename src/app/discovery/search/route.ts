import { NextRequest, NextResponse } from "next/server";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { withNoindex } from "@/lib/api/public-read-robots";
import { getDb } from "@/lib/db/client";
import { productionFindDeps } from "@/lib/discovery-api/find-deps";
import { parseDiscoverySearchQuery } from "@/lib/discovery-api/query";
import { runDiscoverySearch } from "@/lib/discovery-api/search";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "find", RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
  if (!gate.ok) {
    const headers = new Headers(gate.response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(gate.response.body, { status: gate.response.status, headers });
  }

  const parsed = parseDiscoverySearchQuery(request.nextUrl.searchParams);
  if (!parsed.ok) {
    return NextResponse.json(parsed.body, {
      status: parsed.status,
      headers: withNoindex({ ...gate.headers, "Cache-Control": "no-store" }),
    });
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json(
      errorBody({ error: "temporarily_unavailable", message: RECORDS_UNREADABLE_MESSAGE }),
      { status: 503, headers: withNoindex({ ...gate.headers, "Cache-Control": "no-store" }) },
    );
  }

  const out = await runDiscoverySearch({
    query: parsed.query,
    query_used: parsed.query_used,
    limit: parsed.limit,
    limit_clamped: parsed.limit_clamped,
    query_trimmed: parsed.query_trimmed,
    filters: parsed.filters,
    ignored: parsed.ignored,
    deps: productionFindDeps(db),
    db,
  });

  const cacheHeaders = out.ok ? gate.cacheHeaders : gate.headers;
  return NextResponse.json(out.body, {
    status: out.ok ? 200 : out.status,
    headers: withNoindex({
      ...cacheHeaders,
      "Cache-Control": out.ok ? cacheHeaders["Cache-Control"] ?? "public, s-maxage=60, stale-while-revalidate=300" : "no-store",
    }),
  });
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);