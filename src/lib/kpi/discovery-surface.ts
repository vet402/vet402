import type { NextRequest } from "next/server";
import { recordClientUsage, type ClientUsageRoute } from "@/lib/api/client-usage";

export const DISCOVERY_SURFACE_ROUTES = [
  "discovery:agent-card",
  "discovery:agent-json",
  "discovery:llms-txt",
  "discovery:llms-full-txt",
  "discovery:well-known-x402",
] as const;

export type DiscoverySurfaceRoute = (typeof DISCOVERY_SURFACE_ROUTES)[number];

export function recordDiscoverySurfaceHit(request: NextRequest, route: DiscoverySurfaceRoute): void {
  recordClientUsage(request.headers, route as ClientUsageRoute);
}