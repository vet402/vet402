// 日の上限の口ごとの名前（2026-12-14）。台帳の route（x402_overage_payments.route）、呼ばれた口（client_usage_daily の
// route）、get_key_url の ?ref= の記号を 1 か所で対応させる。gate.ts と overage-payment.ts の両方が読む（循環を避けて別の file）。
import { MCP_OTHER_TOOL_LIMIT_ROUTE, MCP_USAGE_ROUTES, type ClientUsageRoute } from "@/lib/api/client-usage";
import { GATEWAY_PAY_PLAN_TOOL, gatewayPayPlanEnabled } from "@/lib/mcp/gateway-pay-plan";
import type { LimitRefSource } from "./limit-ref";

export type KeylessDailyLedgerRoute =
  | "overage:decision"
  | "overage:resource-decision"
  | "overage:check";

/**
 * 台帳の route（x402_overage_payments.route）→ 呼ばれた口（client_usage_daily の route）、get_key_url の ?ref= の記号、
 * 402 で MPP（Solana push）も出すか。MPP は払い手が先に送金するので、判定を返せたときだけ決済するとは言えない。
 * 2026-12-14 から足した /check は x402 の Base だけ（decision の 2 行は main のまま）。
 */
export const LEDGER_ROUTE_SURFACE: Record<KeylessDailyLedgerRoute, { usage: ClientUsageRoute; ref: LimitRefSource; mpp: boolean }> = {
  "overage:decision": { usage: "rest:decision", ref: "r", mpp: true },
  "overage:resource-decision": { usage: "decision", ref: "d", mpp: true },
  // 2026-12-14: 同じ IP の同じ 1 日の枠で数える口を足した（台帳の既存の 2 行は上のまま）。
  "overage:check": { usage: "rest:check", ref: "c", mpp: false },
};

/** この台帳の route の 402 で MPP を出し、MPP の支払いを受けるか。知らない route は main と同じ（出す）。 */
export function overageAcceptsMpp(ledgerRoute: string): boolean {
  return LEDGER_ROUTE_SURFACE[ledgerRoute as KeylessDailyLedgerRoute]?.mpp ?? true;
}

/** 本文で名乗る口（?ref= を付けない決済の経路でも同じ名前で言う）。 */
export function overageLimitSurface(ledgerRoute: string): LimitRefSource {
  return LEDGER_ROUTE_SURFACE[ledgerRoute as KeylessDailyLedgerRoute]?.ref ?? "r";
}

/** 日の枠を超えた応答・使い切り・同じ日の支払いを数える route。台帳の名前ではなく、呼ばれた口。 */
export function dailyLimitUsageRoute(ledgerRoute: string): ClientUsageRoute {
  return LEDGER_ROUTE_SURFACE[ledgerRoute as KeylessDailyLedgerRoute]?.usage ?? "rest:decision";
}

/**
 * MCP の道具が日の上限に当たった行の route。数える道具は mcp:<道具>、ほかは mcp:other_tool（道具の名前は呼び手が選べる）。
 * gateway_pay_plan は旗が無ければ mcp:other_tool（2026-12-23）。
 */
export function mcpDailyLimitUsageRoute(toolName: string): ClientUsageRoute {
  if (toolName === GATEWAY_PAY_PLAN_TOOL && !gatewayPayPlanEnabled()) return MCP_OTHER_TOOL_LIMIT_ROUTE;
  const route = `mcp:${toolName}`;
  return (MCP_USAGE_ROUTES as readonly string[]).includes(route) && route !== "mcp:initialize"
    ? (route as ClientUsageRoute)
    : MCP_OTHER_TOOL_LIMIT_ROUTE;
}
