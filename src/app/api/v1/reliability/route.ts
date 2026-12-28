import { NextRequest } from "next/server";
import { signedJson } from "@/lib/signing/response-signature";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getClientIp } from "@/lib/api/client-ip";
import {
  consumeIpRateLimit,
  ipRateLimitHeaders,
  sharedCacheRateLimitHeaders,
} from "@/lib/api/ip-rate-limit";
import { withNoindex } from "@/lib/api/public-read-robots";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getReliabilityReportCached, type ReliabilityReportOk } from "@/lib/reliability/report";
import { operatorCiteLead } from "@/lib/operator";
import { SITE_URL } from "@/lib/site-url";

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`reliability:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(ipRateLimitHeaders(limited));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return signedJson(request, { error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [], perCaller, { path: "/api/v1/reliability" });
  if (badQuery) return badQuery;

  try {
    const report = await getReliabilityReportCached();
    if (report.status !== "ok") {
      return signedJson(request, report, { status: 503, headers: perCaller });
    }
    const body: ReliabilityReportOk & {
      humanReadable: string;
      license: string;
      licenseUrl: string;
      cite: string;
    } = {
      ...report,
      humanReadable: `${SITE_URL}/reliability`,
      license: "CC-BY-4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      cite: `${operatorCiteLead()} L1 reliability (${report.windowDays}d window). Dataset, computed ${report.computedAt}. ${SITE_URL}/api/v1/reliability`,
    };
    return signedJson(request, body, {
      headers: {
        ...shared,
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
      },
    });
  } catch (error) {
    logServerErrorSafe("reliability_api", error);
    return signedJson(request, { status: "unavailable", reason: "query_failed" }, { status: 503, headers: perCaller });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);