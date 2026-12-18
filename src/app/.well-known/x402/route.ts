// ============================================================
// /.well-known/x402 (2026-12-08). The fan-out document x402scan reads after
// /openapi.json (Merit-Systems/x402scan docs/DISCOVERY.md §B: `version` and
// `resources`, optional `instructions`). The x402 spec itself defines no
// well-known document. Each URL answers 402 with an x402 v2 challenge.
// ============================================================
import type { NextRequest } from "next/server";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";
import { x402WellKnownDocument } from "@/lib/x402/well-known";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:well-known-x402");
  return new Response(JSON.stringify(x402WellKnownDocument(), null, 2) + "\n", {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
