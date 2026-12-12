import { NextResponse } from "next/server";

export const DOCS_INDEX_TITLE = "x402 seller check and API finder docs";

export const DOCS_INDEX_DESCRIPTION =
  "Entrance to the vet402 docs: seller check, API finder, hosted MCP, signed receipts, the payment plan, and the check after a payment.";

/** The production 308 body for clients that ask for JSON. Spaces match the live response. */
export const DOCS_JSON_REDIRECT_BODY = '{"redirect": "/docs/api", "status": "308"}';

/**
 * JSON when the client asks for application/json and does not also ask for text/html.
 * A browser Accept list names text/html. curl with Accept: application/json does not.
 */
export function wantsDocsJson(accept: string | null): boolean {
  if (!accept) return false;
  const types = accept.split(",").map((part) => part.split(";")[0]!.trim().toLowerCase());
  return types.includes("application/json") && !types.includes("text/html");
}

export function docsJsonRedirect(requestUrl?: string): NextResponse {
  // Proxy runtime parses Location with the URL constructor. A relative path throws there.
  // The JSON body stays the relative path either way.
  const location = requestUrl ? new URL("/docs/api", requestUrl).toString() : "/docs/api";
  return new NextResponse(DOCS_JSON_REDIRECT_BODY, {
    status: 308,
    headers: {
      "content-type": "application/json",
      location,
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}
