// ============================================================
// DOCS_INDEX_TITLE、DOCS_INDEX_DESCRIPTION、wantsDocsJson、docsJsonRedirect を export する。
// 入口: DOCS_INDEX_TITLE、DOCS_INDEX_DESCRIPTION、wantsDocsJson、docsJsonRedirect。
// ============================================================
import { NextResponse } from "next/server";

export const DOCS_INDEX_TITLE = "x402 seller check and API finder docs";

export const DOCS_INDEX_DESCRIPTION =
  "Entrance to the vet402 docs: seller check, API finder, hosted MCP, signed receipts, the payment plan, and the check after a payment.";

/**
 * HTML only when Accept includes text/html.
 * Missing Accept, star-slash-star, and application/json keep the old 308 to /docs/api.
 * Next's config redirect writes the destination path as the body (router-server res.end).
 */
export function wantsDocsJson(accept: string | null): boolean {
  if (!accept) return true;
  const types = accept.split(",").map((part) => part.split(";")[0]!.trim().toLowerCase());
  return !types.includes("text/html");
}

export function docsJsonRedirect(requestUrl?: string): NextResponse {
  // A relative Location thrown from the proxy is replaced by Next. This route sets both.
  // Body matches the location, which is what router-server writes for a config redirect.
  const location = requestUrl ? new URL("/docs/api", requestUrl).toString() : "/docs/api";
  const response = new NextResponse(location, {
    status: 308,
    headers: {
      location,
      refresh: `0;url=${location}`,
    },
  });
  // A next.config 308 (see /erc8004) sends no content-type. The Fetch Response default is text/plain.
  response.headers.delete("content-type");
  return response;
}
