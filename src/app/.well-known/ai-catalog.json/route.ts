// AI Catalog（SEP-2127 の docs/discovery.md）。ドメイン単位の発見の入口で、MCP Server Card を指す。
// 中身と理由は src/lib/mcp/server-card.ts。
import type { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { AI_CATALOG_MEDIA_TYPE, aiCatalog, discoveryPreflight, discoveryResponse } from "@/lib/mcp/server-card";

export function GET(request: NextRequest) {
  return discoveryResponse(request, aiCatalog(), AI_CATALOG_MEDIA_TYPE);
}

export function OPTIONS() {
  return discoveryPreflight();
}

const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
