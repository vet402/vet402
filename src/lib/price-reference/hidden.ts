import { NextRequest, NextResponse } from "next/server";

const DOCS_URL = "https://vet402.com/docs/api";
const SCHEMA_URL = "https://vet402.com/openapi.yaml";

/** Same JSON 404 as /api/[...unmatched] so an off flag does not advertise the route. */
export function priceReferenceHiddenNotFound(request: NextRequest): NextResponse {
  return NextResponse.json(
    {
      error: "not_found",
      path: request.nextUrl.pathname.slice(0, 256),
      message:
        "No API route matches this path. See the documented endpoints at /docs/api, or the machine-readable schema at /openapi.yaml.",
      documentation: DOCS_URL,
      schema: SCHEMA_URL,
    },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}
