// GET /api/v1/diagnose — 未掲載 URL の 402 を 1 回読んで検査する。支払わない。
import { NextResponse } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import { UNSAFE_TARGET_FIX, unsafeTargetAnswer } from "@/lib/diagnose/fix-steps";
import { diagnoseLive, type DiagnoseBody, type DiagnoseLiveInput } from "@/lib/diagnose/diagnose";
import { SELLER_HOST_LIMIT, sellerHostRateLimit, type SellerHostLimit } from "@/lib/diagnose/host-limit";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { ABSOLUTE_URL_ERROR } from "@/lib/mcp/text";

const ALLOWED_QUERY = ["url", "method", "network"] as const;

function json(status: number, body: object, cache: string): Response {
  return NextResponse.json(body, {
    status,
    headers: withNoindex({ "Cache-Control": cache }),
  });
}

export type DiagnoseDeps = Pick<DiagnoseLiveInput, "fetchImpl" | "resolve" | "now" | "dbPresent" | "catalogLookup" | "timeoutMs"> & { hostLimit?: SellerHostLimit };

export async function handleDiagnose(request: Request, { hostLimit = sellerHostRateLimit, ...deps }: DiagnoseDeps = {}): Promise<Response> {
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

  const networkParsed = parseListingNetworkQuery(url.searchParams.get("network"));
  if (!networkParsed.ok) {
    return json(400, errorBody({ error: "invalid_network", message: "network must be a CAIP-2 id or a published slug such as base or solana." }), "no-store");
  }
  const network = networkParsed.pickOpts.network;

  // 1 つの売り手へ、多くの IP から読みに行かせない。after-pay の読みと同じ桶。
  const limited = await hostLimit(new URL(urlRaw).hostname);
  if (!limited.allowed) {
    const headers = withNoindex({ "Cache-Control": "no-store", "Retry-After": String(limited.retryAfter ?? 60) });
    if (limited.unavailable) {
      return NextResponse.json(
        errorBody({
          error: "temporarily_unavailable",
          message: "vet402 could not count its reads of this seller host, so it did not read it. This says nothing about the seller. Send the same request again after Retry-After seconds.",
        }),
        { status: 503, headers },
      );
    }
    return NextResponse.json(
      errorBody({
        error: "rate_limited",
        message: `vet402 reads one seller host up to ${SELLER_HOST_LIMIT} times a minute, counted across callers. Send this request again after Retry-After seconds.`,
      }),
      { status: 429, headers },
    );
  }

  const out = await diagnoseLive({ url: urlRaw, method, ...(network ? { network } : {}), ...deps });
  if (!out.ok) return json(400, { error: "unsafe_target", ...unsafeTargetAnswer(urlRaw), how_to_fix: UNSAFE_TARGET_FIX }, "no-store");
  const cache = out.body.http_status === null ? "no-store" : "public, max-age=60, s-maxage=60";
  return json(200, out.body satisfies DiagnoseBody, cache);
}
