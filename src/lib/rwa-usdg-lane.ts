// USDG（Robinhood Chain）有料レーンの開閉。入口: rwaUsdgLaneOpen。
// 呼び手: GET /api/v1/rwa/paid/facts、/.well-known/x402、/docs/api、/rwa、openapi の案内。

export const RWA_USDG_LANE_ENV = "RWA_USDG_LANE";

/** 環境 RWA_USDG_LANE が "open" のときだけ USDG 口が動く。既定は閉。 */
export function rwaUsdgLaneOpen(): boolean {
  return process.env[RWA_USDG_LANE_ENV] === "open";
}

export const RWA_USDG_LANE_CLOSED_DETAIL =
  "Payment in USDG on Robinhood Chain is closed for now, because the facilitator that settles it cannot submit payments there. Nothing was charged. The same record is sold in USDC on Base at pay_instead.";

export function rwaUsdgLanePayInsteadUrl(origin: string, address: string): string {
  return `${origin}/api/v1/rwa/paid/base/facts/${address.toLowerCase()}?chain=4663`;
}

export function rwaUsdgLaneClosedBody(origin: string, address: string) {
  return {
    error: "payment_lane_closed" as const,
    charged: false as const,
    pay_instead: rwaUsdgLanePayInsteadUrl(origin, address),
    detail: RWA_USDG_LANE_CLOSED_DETAIL,
  };
}

/** /docs/api の USDG 欄（閉） */
export function rwaUsdgLaneClosedNote(): string {
  return "Closed for now: the answer is 503 with charged false and the Base URL in pay_instead.";
}

/** /rwa の案内（閉） */
export function rwaUsdgLaneClosedPageSentence(): string {
  return "The USDG lane on Robinhood Chain is closed for now. The same record is sold in USDC on Base.";
}