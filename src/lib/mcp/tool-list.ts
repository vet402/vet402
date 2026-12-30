// ============================================================
// 今の設定で tools/list が返す道具の一覧（/docs/mcp の道具の節が使う・2026-12-23）。
// 入口: mcpToolList。登録そのもの（registerVet402Tools）を記録するだけの相手に通すので、数・順・読み書きの別が実物とずれない。
// ============================================================
import type { McpServer } from "@modelcontextprotocol/server";
import { FULL_ENTRY, type McpEntry } from "./entries";
import { registerVet402Tools, type McpDeps } from "./tools";
import { TOOL_TEXT } from "./text";

export type McpToolSummary = { name: string; title: string; description: string; readOnly: boolean };

/** /docs/mcp にだけ載る細かい決まり（tools/list には載せない）。 */
export function toolDetail(name: string, description: string): string | null {
  const text = (TOOL_TEXT as Record<string, { detail?: string; descriptionProtect?: string; detailProtect?: string }>)[name];
  return (description === text?.descriptionProtect ? text.detailProtect : text?.detail) ?? null;
}

export function mcpToolList(entry: McpEntry = FULL_ENTRY): McpToolSummary[] {
  const tools: McpToolSummary[] = [];
  const recorder = {
    registerTool(name: string, meta: { title: string; description: string; annotations: { readOnlyHint: boolean } }) {
      tools.push({ name, title: meta.title, description: meta.description, readOnly: meta.annotations.readOnlyHint });
    },
  };
  // 道具の中身は呼ばれないので、deps は空でよい。
  registerVet402Tools(recorder as unknown as McpServer, {} as McpDeps, { unavailable: false }, entry);
  return tools;
}
