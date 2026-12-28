import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders, sharedCacheRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { listObservatoryChanges } from "@/lib/observatory/changes-feed";
import { withNoindex } from "@/lib/api/public-read-robots";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { errorBody, RATE_LIMITED_MESSAGE, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { hostOfText } from "@/lib/api/host-of-text";
import { ignoredQuery } from "@/lib/api/ignored-query";
import { changesNothing } from "@/lib/api/query-fault";
import { getDb } from "@/lib/db/client";
import { parseSellerHostParam } from "@/lib/sellers/host";

const ALLOWED_QUERY = ["since", "host", "limit"] as const;
/** 売り手を絞るつもりで送られる名前。読むのは host だけ。 */
const HOST_LIKE = new Set(["url", "resource", "endpoint", "origin", "domain", "hostname", "seller", "q"]);

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-changes:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: perCaller });
  }

  const since = request.nextUrl.searchParams.get("since");
  if (since !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(since)) {
    return NextResponse.json(errorBody({ error: "invalid_since", message: "since must be the changeId (uuid) of a row this route returned." }), { status: 400, headers: perCaller });
  }
  const hostSent = request.nextUrl.searchParams.get("host");
  // 今まで読めたホスト名はそのまま。URL を渡された時だけホスト名を取り出す。
  const host = hostSent && !parseSellerHostParam(hostSent) ? (hostOfText(hostSent) ?? hostSent) : hostSent;
  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Number(limitParam) : undefined;
  if (limitParam !== null && (!Number.isFinite(limit) || limit! < 1)) {
    return NextResponse.json(errorBody({ error: "invalid_limit", message: "limit must be a number from 1 to 100. Example: limit=20" }), { status: 400, headers: perCaller });
  }

  try {
    const changes = await listObservatoryChanges({ since, host, limit });
    return NextResponse.json({ ...changesLead(request.nextUrl.searchParams, host, since, changes.length), changes }, { headers: shared });
  } catch (error) {
    logServerErrorSafe("observatory_changes", error);
    return NextResponse.json(errorBody({ error: "changes_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: perCaller });
  }
}

/** 使わなかった引数と、空の一覧の意味。どちらも無ければ何も足さない。 */
function changesLead(params: URLSearchParams, host: string | null, since: string | null, count: number) {
  const ignored = ignoredQuery(params, ALLOWED_QUERY, (name) => (HOST_LIKE.has(name) ? "host" : null));
  const lead: { ignored_query?: typeof ignored; note?: string; next?: string } = {};
  if (ignored.length > 0) lead.ignored_query = ignored;
  const meantHost = ignored.find((q) => q.did_you_mean === "host");
  if (meantHost && !host) {
    lead.note = "This answer is not about one seller. host was not sent, so the list is not filtered by seller.";
    // since と limit は残す。ほかに読まない引数があれば（売り手が 2 つある時も）、落とした URL は渡さない。
    const others = [...new Set(params.keys())].filter((k) => k !== meantHost.name && !(ALLOWED_QUERY as readonly string[]).includes(k) && !changesNothing(k));
    if (others.length === 0 && params.getAll(meantHost.name).length === 1) {
      const kept = new URLSearchParams();
      for (const k of ["since", "limit"]) if (params.has(k)) kept.set(k, params.get(k)!);
      lead.next = `https://vet402.com/api/v1/observatory/changes?host=${hostOfText(params.get(meantHost.name)) ?? "<host name>"}${kept.size > 0 ? `&${kept}` : ""}`;
    }
  } else if (host && !parseSellerHostParam(host)) {
    lead.note = "host could not be read as a host name, so no change was looked up. Example: host=api.exa.ai";
  } else if (host && count === 0 && getDb()) {
    lead.note = `vet402 has no change on record for ${parseSellerHostParam(host)}${since ? " after that change id" : ""}.`;
  }
  return lead;
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);