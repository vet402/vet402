import type { NextRequest } from "next/server";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";
import { readProductionSettledPurchases } from "@/lib/observatory/public-settled-count";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:agent-card");
  const settled = await readProductionSettledPurchases();
  const body = JSON.stringify(agentCardForSettled(settled), null, 2) + "\n";
  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
