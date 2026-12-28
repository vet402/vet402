import { NextResponse } from "next/server";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";
import { readProductionSettledPurchases } from "@/lib/observatory/public-settled-count";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/** 古い道。308 のまま、本文に agent-card.json と同じ中身を載せる（転送を追わない客もその場で読める）。 */
export async function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:agent-json");
  const target = new URL("/.well-known/agent-card.json", request.url);
  const body = JSON.stringify(agentCardForSettled(await readProductionSettledPurchases()), null, 2) + "\n";
  return new NextResponse(body, {
    status: 308,
    headers: {
      location: target.toString(),
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
