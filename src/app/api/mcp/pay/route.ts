// 道具を 3 つに絞った MCP の入口。公開の URL は https://vet402.com/mcp/pay（next.config.ts の rewrite）。
// 中身は /mcp と同じ handler（../route.ts の mcpEntryHandlers）。違いは src/lib/mcp/entries.ts の PAY_ENTRY だけ。
import type { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { PAY_ENTRY } from "@/lib/mcp/entries";
import { mcpEntryHandlers } from "../route";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const entry = mcpEntryHandlers(PAY_ENTRY);

export function POST(request: NextRequest): Promise<Response> {
  return entry.POST(request);
}
export function GET(request: NextRequest): Promise<Response> {
  return entry.GET(request);
}
export function OPTIONS(): Promise<Response> {
  return entry.OPTIONS();
}
export function DELETE(): Promise<Response> {
  return entry.DELETE();
}

const __disallowed = exportDisallowedMethodHandlers(["POST", "GET", "OPTIONS", "DELETE"]);
export const { PUT, PATCH } = __disallowed;
export const HEAD = headFromGet(GET);
