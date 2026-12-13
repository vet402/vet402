// 日の上限の口ごとの名前（2026-12-14）。台帳の route（x402_overage_payments.route）、呼ばれた口（client_usage_daily の
// route）、get_key_url の ?ref= の記号を 1 か所で対応させる。gate.ts と overage-payment.ts の両方が読む（循環を避けて別の file）。
import { MCP_OTHER_TOOL_LIMIT_ROUTE, MCP_USAGE_ROUTES, type ClientUsageRoute } from "@/lib/api/client-usage";
import type { LimitRefSource } from "./limit-ref";

export type KeylessDailyLedgerRoute = "overage:decision" | "overage:resource-decision";

/** 台帳の route（x402_overage_payments.route）→ 呼ばれた口（client_usage_daily の route）と、get_key_url の ?ref= の記号。 */
export const LEDGER_ROUTE_SURFACE: Record<KeylessDailyLedgerRoute, { usage: ClientUsageRoute; ref: LimitRefSource }> = {
  "overage:decision": { usage: "rest:decision", ref: "r" },
  "overage:resource-decision": { usage: "decision", ref: "d" },
};

/** 日の枠を超えた応答・使い切り・同じ日の支払いを数える route。台帳の名前ではなく、呼ばれた口。 */
export function dailyLimitUsageRoute(ledgerRoute: string): ClientUsageRoute {
  return LEDGER_ROUTE_SURFACE[ledgerRoute as KeylessDailyLedgerRoute]?.usage ?? "rest:decision";
}

/** MCP の道具が日の上限に当たった行の route。数える道具は mcp:<道具>、ほかは mcp:other_tool（道具の名前は呼び手が選べる）。 */
export function mcpDailyLimitUsageRoute(toolName: string): ClientUsageRoute {
  const route = `mcp:${toolName}`;
  return (MCP_USAGE_ROUTES as readonly string[]).includes(route) && route !== "mcp:initialize"
    ? (route as ClientUsageRoute)
    : MCP_OTHER_TOOL_LIMIT_ROUTE;
}
