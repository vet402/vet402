import { errorBody } from "@/lib/api/error-body";
import { NextRequest, NextResponse } from "next/server";
import { apiNotFoundFields } from "@/lib/front-door/api-not-found";

/** Same JSON 404 as /api/[...unmatched] so an off flag does not advertise the route. */
export function priceReferenceHiddenNotFound(request: NextRequest): NextResponse {
  return NextResponse.json(errorBody({ error: "not_found", ...apiNotFoundFields(request) }), { status: 404, headers: { "Cache-Control": "no-store" } });
}
