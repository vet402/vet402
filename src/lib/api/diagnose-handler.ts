// GET /api/v1/diagnose — 未掲載 URL の 402 を 1 回読んで検査する。支払わない。
import { NextResponse } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import { UNSAFE_TARGET_FIX } from "@/lib/diagnose/fix-steps";
import { diagnoseLive, type DiagnoseBody, type DiagnoseLiveInput } from "@/lib/diagnose/diagnose";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { ABSOLUTE_URL_ERROR } from "@/lib/mcp/text";

const ALLOWED_QUERY = ["url", "method"] as const;

function json(status: number, body: object, cache: string): Response {
  return NextResponse.json(body, {
    status,
    headers: withNoindex({ "Cache-Control": cache }),
  });
}

export type DiagnoseDeps = Pick<DiagnoseLiveInput, "fetchImpl" | "resolve" | "now" | "dbPresent" | "catalogLookup" | "timeoutMs">;

export async function handleDiagnose(request: Request, deps: DiagnoseDeps = {}): Promise<Response> {
  const url = new URL(request.url);
  const badQuery = rejectUnknownQuery(url.searchParams, [...ALLOWED_QUERY], {}, {
    path: "/api/v1/diagnose",
    accepts: (q) => isHttpsAbsoluteUrl(q.get("url") ?? "") && /^(?:get|post)$/i.test(q.get("method") ?? "GET"),
  });
  if (badQuery) {
    badQuery.headers.set("x-robots-tag", "noindex");
    badQuery.headers.set("cache-control", "no-store");
    return badQuery;
  }

  const urlRaw = url.searchParams.get("url");
  if (!urlRaw || !isHttpsAbsoluteUrl(urlRaw)) {
    return json(400, { error: "invalid_url", message: ABSOLUTE_URL_ERROR }, "no-store");
  }

  const methodRaw = url.searchParams.get("method");
  if (methodRaw !== null && methodRaw.toUpperCase() !== "GET" && methodRaw.toUpperCase() !== "POST") {
    return json(400, { error: "invalid_method", message: "method must be GET or POST." }, "no-store");
  }
  const method = methodRaw?.toUpperCase() === "POST" ? "POST" : "GET";

  const out = await diagnoseLive({ url: urlRaw, method, ...deps });
  if (!out.ok) return json(400, { error: "unsafe_target", how_to_fix: UNSAFE_TARGET_FIX }, "no-store");
  const cache = out.body.http_status === null ? "no-store" : "public, max-age=60, s-maxage=60";
  return json(200, out.body satisfies DiagnoseBody, cache);
}
