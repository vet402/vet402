import { NextResponse, type NextRequest } from "next/server";
import { sellerHostOfCanonicalUrl } from "@/lib/decision/seller-refunds";
import { readPaidCheckSellerVerdictHistory } from "@/lib/paid-check/seller-verdict-history";

export type PaidCheckEnrichDeps = {
  readHistory?: typeof readPaidCheckSellerVerdictHistory;
  now?: () => Date;
};

/** Adds seller verdict history to a settled paid /check 200. Does not touch payment headers or the check fields. */
export async function enrichPaidCheckResponse(
  response: NextResponse,
  request: NextRequest,
  deps: PaidCheckEnrichDeps = {},
): Promise<NextResponse> {
  if (response.status !== 200) return response;
  const ct = response.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) return response;

  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  if (typeof body !== "object" || body === null) return response;
  if ((body as { not_in_catalog?: unknown }).not_in_catalog === true) return response;

  const urlParam = request.nextUrl.searchParams.get("url");
  const host =
    (typeof (body as { canonical_url?: unknown }).canonical_url === "string"
      ? sellerHostOfCanonicalUrl((body as { canonical_url: string }).canonical_url)
      : null) ??
    (urlParam
      ? (() => {
          try {
            return sellerHostOfCanonicalUrl(urlParam);
          } catch {
            return null;
          }
        })()
      : null);
  if (!host) return response;

  const readHistory = deps.readHistory ?? readPaidCheckSellerVerdictHistory;
  const history = await readHistory(host, (deps.now ?? (() => new Date()))());

  const merged = { ...body, history };
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new NextResponse(JSON.stringify(merged), { status: 200, headers });
}