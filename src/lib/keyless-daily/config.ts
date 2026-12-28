// ============================================================
// KEYLESS_DAILY_CHECK_LIMIT、KEYLESS_DAILY_MCP_LIMIT、KEYLESS_DAILY_CHECK_LIMIT_LABEL、OVERAGE_DEFAULT_PRICE_ATOMIC、OVERAGE_ROUTE_DECISION、OVERAGE_ROUTE_RESOURCE_DECISION、keylessDailyEnabled、overagePriceAtomic を export する。
// 入口: KEYLESS_DAILY_CHECK_LIMIT、KEYLESS_DAILY_MCP_LIMIT、KEYLESS_DAILY_CHECK_LIMIT_LABEL、OVERAGE_DEFAULT_PRICE_ATOMIC、OVERAGE_ROUTE_DECISION、OVERAGE_ROUTE_RESOURCE_DECISION、keylessDailyEnabled、overagePriceAtomic。
// ============================================================
/**
 * 2026-12-28（オーナー承認）: 鍵なしの日の無料枠を 2 つに分けた。数え方は usage.ts の KeylessDailyPool。
 * CHECK: GET /api/v1/check（https://vet402.com/https://… の形も同じ handler）と decision の 2 つの口。1 つの IP・UTC の日。
 *        有効な鍵の decision にも、鍵ごとに同じ回数を月の枠の前に付ける（guard.ts の applyDecisionRateLimit）。
 * MCP:   /check のページと、check_x402_seller 以外の MCP の道具。
 */
export const KEYLESS_DAILY_CHECK_LIMIT = 1000;
export const KEYLESS_DAILY_MCP_LIMIT = 100;

/** 公開の文に書く形（"1,000"）。 */
export const KEYLESS_DAILY_CHECK_LIMIT_LABEL = KEYLESS_DAILY_CHECK_LIMIT.toLocaleString("en-US");

/** 「鍵は要らない」と書く MCP の道具の説明の横に置く上限（check_x402_seller 以外。gate.ts の isKeylessDailyCountableMcpTool）。 */
export const MCP_TOOL_DAILY_NOTE = `Without a key, each call counts toward the first ${KEYLESS_DAILY_MCP_LIMIT} free calls per IP each UTC day.`;

export const OVERAGE_DEFAULT_PRICE_ATOMIC = "2000";

export const OVERAGE_ROUTE_DECISION = "overage:decision";
export const OVERAGE_ROUTE_RESOURCE_DECISION = "overage:resource-decision";
// 2026-12-14: 日の上限を /check にも掛けた（presign・resolve・check_x402_seller は数えない・特命A 12/14）。台帳の既存の 2 行の名前は変えず、口ごとに足す。
export const OVERAGE_ROUTE_CHECK = "overage:check";

export function keylessDailyEnabled(): boolean {
  const v = process.env.KEYLESS_DAILY_X402?.trim();
  if (!v) return false;
  return v === "1" || v.toLowerCase() === "true";
}

/** 上限を超えた 1 回の値段を USDC の表示（例 "0.002"）で。公開の文はここから作り、値段を直書きしない。 */
export function overagePriceUsdcLabel(): string {
  return (Number(overagePriceAtomic()) / 1_000_000).toString();
}

export function overagePriceAtomic(): string {
  const raw = process.env.X402_OVERAGE_PRICE_ATOMIC?.trim();
  if (!raw) return OVERAGE_DEFAULT_PRICE_ATOMIC;
  if (!/^[1-9]\d*$/.test(raw)) return OVERAGE_DEFAULT_PRICE_ATOMIC;
  return raw;
}