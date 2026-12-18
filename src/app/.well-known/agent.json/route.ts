import { NextResponse } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:agent-json");
  const target = new URL("/.well-known/agent-card.json", request.url);
  return NextResponse.redirect(target, 308);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);