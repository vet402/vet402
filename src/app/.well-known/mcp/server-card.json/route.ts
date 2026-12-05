// MCP Server Card（SEP-2127）。古い案の場所 /.well-known/mcp/server-card.json に同じカードを出す（クローラー向けの互換）。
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
