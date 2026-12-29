// ============================================================
// MCP の入口の表（2026-12-29）。同じサーバーに、道具の数の違う URL が 2 つある。
// 入口: FULL_ENTRY（/mcp。全部の道具）と PAY_ENTRY（/mcp/pay。支払いの前後に要る 3 つだけ・答えは短い形だけ）。
// 上限・数え方・鍵・道具の中身は src/app/api/mcp/route.ts と tools.ts の 1 つだけで、ここには書かない。
//
// クエリでなく道で分ける: GitHub の公式の MCP（https://api.githubcopilot.com/mcp/x/<toolset>）が同じ形で、
// 主な客の導入の手順がそのまま使える。クエリは人が写す時に落ちると、黙って 14 個の側につながる。
// ============================================================
import { PAY_ENTRY_INSTRUCTIONS, SERVER_INSTRUCTIONS, SITE } from "./text";

export type McpEntry = {
  url: string;
  instructions: string;
  /** null は全部。 */
  tools: ReadonlySet<string> | null;
  /** true なら structuredContent も、text と同じ短い形にする（answer-text.ts の compactAnswer）。 */
  compact: boolean;
};

export const FULL_ENTRY: McpEntry = { url: `${SITE}/mcp`, instructions: SERVER_INSTRUCTIONS, tools: null, compact: false };

/** 名前は tools.ts の TOOL_NAMES と同じ（tests/mcp-pay-entry-1229.test.ts が突き合わせる）。 */
export const PAY_ENTRY: McpEntry = {
  url: `${SITE}/mcp/pay`,
  instructions: PAY_ENTRY_INSTRUCTIONS,
  tools: new Set(["find_x402_sellers", "check_x402_seller", "check_after_payment"]),
  compact: true,
};
