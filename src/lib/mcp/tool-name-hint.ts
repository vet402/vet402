// ============================================================
// 無い道具の名前で呼ばれた時の誤りに、近い名前を足す（2026-12-28 F29）。
// 入口: withToolNameHint。SDK が作る「Tool X not found」の文だけを書き換える。名前は英数字の短い物だけを扱う。
// ============================================================
import { editDistance } from "./ignored-args";
import { FULL_ENTRY, type McpEntry } from "./entries";
import { mcpToolList } from "./tool-list";

const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** 語の重なりが一番多い道具。重なりが同じなら、つづりの近い方。何も重ならなければ null。 */
export function nearestTool(name: string, tools: readonly string[]): string | null {
  const asked = words(name.replace(/([a-z])([A-Z])/g, "$1_$2"));
  const ranked = tools
    .map((tool) => ({ tool, shared: words(tool).filter((w) => asked.includes(w)).length, distance: editDistance(tool, name.toLowerCase()) }))
    .sort((a, b) => b.shared - a.shared || a.distance - b.distance || a.tool.localeCompare(b.tool));
  const best = ranked[0];
  return best && (best.shared > 0 || best.distance <= 3) ? best.tool : null;
}

export function withToolNameHint(body: string, tool: unknown, entry: McpEntry = FULL_ENTRY): string {
  if (typeof tool !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(tool)) return body;
  const said = `Tool ${tool} not found`;
  if (!body.includes(`${said}"`)) return body;
  // 絞った入口に無いだけの道具は、近い名前でなく、在る場所を言う。
  if (entry.tools && mcpToolList().some((t) => t.name === tool)) return body.replace(`${said}"`, `${said} at ${entry.url}. It is at ${FULL_ENTRY.url}."`);
  const near = nearestTool(tool, mcpToolList(entry).map((t) => t.name));
  return body.replace(`${said}"`, `${said}. ${near ? `Did you mean ${near}? ` : ""}tools/list has the names."`);
}
