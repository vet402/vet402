import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:llms-txt");
  const body = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}