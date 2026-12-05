// MCP Server Card（SEP-2127）。公開の URL は https://vet402.com/mcp/server-card（next.config.ts の rewrite）。
// 中身と理由は src/lib/mcp/server-card.ts。
import type { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { discoveryPreflight, discoveryResponse, serverCard, SERVER_CARD_MEDIA_TYPE } from "@/lib/mcp/server-card";

export function GET(request: NextRequest) {
  return discoveryResponse(request, serverCard(), SERVER_CARD_MEDIA_TYPE);
}

export function OPTIONS() {
  return discoveryPreflight();
}

const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
