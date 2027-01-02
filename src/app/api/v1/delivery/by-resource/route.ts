/**
 * GET /api/v1/delivery/by-resource — Bazaar resource URL ごとの vet402 delivery 欄（F10・2026-11-25）。
 */
import { NextRequest, NextResponse } from "next/server";
import { DeliveryFeedExportBusy } from "@/lib/delivery/sellers-feed-cache";
import { exportBusyResponse, rejectUnknownQuery } from "@/lib/api/export-guard";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit, PUBLIC_DISCLAIMER } from "@/lib/api/public-route";
import { withNoindex } from "@/lib/api/public-read-robots";
import {
  BAZAAR_DELIVERY_RATE_PER_MIN,
  bazaarCatalogProbeMethod,
  bazaarDeliveryEnvelope,
} from "@/lib/delivery/bazaar-field";
import { readBazaarDeliveryByResourceUrl } from "@/lib/delivery/bazaar-read";
import { isKnownNetworkFilterInput, toCaip2 } from "@/lib/observatory/chains";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";

const ALLOWED_QUERY = ["url", "method", "network"] as const;

const INVALID_NETWORK_MESSAGE =
  "network must be a CAIP-2 id or a published slug such as base or celo. Example: ?network=base";

function parseByResourceNetworkQuery(
  sent: boolean,
  raw: string | null,
): { ok: true; caip2: string } | { ok: false } | { ok: true; caip2: null } {
  if (!sent) return { ok: true, caip2: null };
  if (raw === null || raw.trim() === "") return { ok: false };
  const trimmed = raw.trim();
  const caip = toCaip2(trimmed);
  const chain = caip ?? trimmed;
  if (!isKnownNetworkFilterInput(trimmed) && !isKnownNetworkFilterInput(chain)) return { ok: false };
  const echo = toCaip2(chain) ?? chain;
  if (!isKnownNetworkFilterInput(echo)) return { ok: false };
  return { ok: true, caip2: echo };
}

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "delivery-bazaar", BAZAAR_DELIVERY_RATE_PER_MIN, 60_000);
  if (!gate.ok) return gate.response;

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [...ALLOWED_QUERY], gate.headers, { path: "/api/v1/delivery/by-resource", accepts: (q) => isHttpsAbsoluteUrl(q.get("url") ?? "") });
  if (badQuery) return badQuery;

  const urlRaw = request.nextUrl.searchParams.get("url");
  if (!urlRaw || urlRaw.trim() === "") {
    return NextResponse.json(errorBody({ error: "invalid_url", message: "url must be an absolute https URL. Example: ?url=https%3A%2F%2Fapi.exa.ai%2Fsearch" }), { status: 400, headers: gate.headers });
  }

  const methodRaw = request.nextUrl.searchParams.get("method");
  const methodHint = methodRaw && methodRaw.trim() !== "" ? bazaarCatalogProbeMethod(methodRaw) : null;

  const networkSent = request.nextUrl.searchParams.has("network");
  const networkRaw = request.nextUrl.searchParams.get("network");
  const networkParsed = parseByResourceNetworkQuery(networkSent, networkRaw);
  if (!networkParsed.ok) {
    return NextResponse.json(errorBody({ error: "invalid_network", message: INVALID_NETWORK_MESSAGE }), {
      status: 400,
      headers: gate.headers,
    });
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: gate.headers });
  }

  try {
    const hit = await readBazaarDeliveryByResourceUrl(db, urlRaw.trim(), methodHint, networkParsed.caip2);
    if (!hit) {
      return NextResponse.json(errorBody({ error: "invalid_url", message: "url must be an absolute https URL. Example: ?url=https%3A%2F%2Fapi.exa.ai%2Fsearch" }), { status: 400, headers: gate.headers });
    }
    return NextResponse.json(
      {
        url: hit.canonicalUrl,
        delivery: hit.delivery,
        ...(networkParsed.caip2 !== null ? { network: networkParsed.caip2 } : {}),
        ...bazaarDeliveryEnvelope(hit.snapshot),
        disclaimer: PUBLIC_DISCLAIMER,
      },
      {
        headers: withNoindex(gate.cacheHeaders),
      },
    );
  } catch (error) {
    if (error instanceof DeliveryFeedExportBusy) return exportBusyResponse(error, gate.headers);
    logServerErrorSafe("delivery.by_resource", error);
    return NextResponse.json(errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), { status: 503, headers: gate.headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);