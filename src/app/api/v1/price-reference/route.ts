import { NextRequest, NextResponse } from "next/server";
import { apiMethodNotAllowed, headFromGet } from "@/lib/api/method-not-allowed";
import { publicRateLimit } from "@/lib/api/public-route";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { withNoindex } from "@/lib/api/public-read-robots";
import { recordClientUsage } from "@/lib/api/client-usage";
import { runGetPriceReference, USE_BUCKET_ERROR_HINT } from "@/lib/price-reference/handle";
import { priceReferenceEnabled } from "@/lib/price-reference/config";
import { priceReferenceHiddenNotFound } from "@/lib/price-reference/hidden";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function errorJson(code: string, message: string, status: number) {
  return NextResponse.json({ error: code, message }, { status, headers: withNoindex({ "Cache-Control": "no-store" }) });
}

export async function GET(request: NextRequest) {
  if (!priceReferenceEnabled()) return priceReferenceHiddenNotFound(request);
  const gate = await publicRateLimit(request, "price-reference", RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
  if (!gate.ok) {
    const headers = new Headers(gate.response.headers);
    for (const [k, v] of Object.entries(withNoindex({ "Cache-Control": "no-store" }))) {
      headers.set(k, v);
    }
    return new Response(gate.response.body, { status: gate.response.status, headers });
  }
  const url = new URL(request.url);
  const result = await runGetPriceReference(url.searchParams.get("use_bucket"), url.searchParams.get("network"));
  if (!result.ok) {
    if (result.code === "missing_use_bucket") {
      return errorJson("missing_use_bucket", `Query parameter use_bucket is required. ${USE_BUCKET_ERROR_HINT}`, 400);
    }
    if (result.code === "invalid_use_bucket") {
      return errorJson("invalid_use_bucket", `Unknown use_bucket. ${USE_BUCKET_ERROR_HINT}`, 400);
    }
    if (result.code === "invalid_network") {
      return errorJson("invalid_network", "network must be a CAIP-2 id such as eip155:8453.", 400);
    }
    if (result.code === "signature_unavailable") {
      return errorJson("signature_unavailable", "Signed price reference is not available right now.", 503);
    }
    return errorJson("temporarily_unavailable", "The vet402 database could not be read. Retry in 30 seconds.", 503);
  }
  recordClientUsage(request.headers, "rest:price_reference");
  const headers = new Headers(withNoindex({ "Cache-Control": "no-store, max-age=0" }));
  for (const [k, v] of Object.entries(gate.cacheHeaders)) headers.set(k, v);
  return NextResponse.json(result.body, { status: 200, headers });
}

function hiddenOrMethodNotAllowed(request: NextRequest) {
  if (!priceReferenceEnabled()) return priceReferenceHiddenNotFound(request);
  return apiMethodNotAllowed(["GET"]);
}

export const POST = hiddenOrMethodNotAllowed;
export const PUT = hiddenOrMethodNotAllowed;
export const PATCH = hiddenOrMethodNotAllowed;
export const DELETE = hiddenOrMethodNotAllowed;
export const OPTIONS = hiddenOrMethodNotAllowed;
export const HEAD = headFromGet(GET);
