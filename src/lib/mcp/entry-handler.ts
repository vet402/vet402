// ============================================================
// 入口（entries.ts）1 つ分の MCP の server。入口: createEntryHandler、toolsListChars。
// route と、/docs/mcp に載せる字数の測り手が同じ物を使う（載せた数が実物とずれない）。
// ============================================================
import { createMcpHandler } from "mcp-handler";
import { readBodyCapped } from "@/lib/net/read-capped";
import type { McpEntry } from "./entries";
import { MCP_SERVER_INFO } from "./server-info";
import { registerVet402Tools, type McpDeps, type McpRequestState } from "./tools";

export function createEntryHandler(entry: McpEntry, deps: McpDeps, state: McpRequestState) {
  return createMcpHandler((server) => registerVet402Tools(server, deps, state, entry), {
    serverInfo: { ...MCP_SERVER_INFO },
    instructions: entry.instructions,
    // Stateless: there is no session that can deliver notifications/tools/list_changed.
    // The SDK default is listChanged true, which leads clients to open a GET stream.
    // GET here is 405 unless the client asked for HTML, so those clients stop after initialize.
    capabilities: { tools: { listChanged: false } },
    maxSubscriptions: 0,
  });
}

/** この入口の tools/list の result を JSON にした字数。道具の中身は呼ばれないので、deps は空でよい。 */
export async function toolsListChars(entry: McpEntry): Promise<number> {
  const res = await createEntryHandler(entry, {} as McpDeps, { unavailable: false })(
    new Request(entry.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  const text = await readBodyCapped(res, 1024 * 1024);
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.stringify((JSON.parse(line ? line.slice(5) : text) as { result: unknown }).result).length;
}
