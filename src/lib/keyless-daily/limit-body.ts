// ============================================================
// keylessDailyLimitFields を export する。
// 入口: keylessDailyLimitFields。
// ============================================================
import { SIGNUP_URL } from "@/lib/api/next-step";
import { SITE_URL } from "@/lib/site-url";
import { PRO_KEYLESS_PUBLIC_URL, proKeylessLimitClause } from "@/lib/billing/pro-usdc-copy";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT } from "./config";
import { signupUrlWithLimitRef, type LimitRefSource } from "./limit-ref";

/**
 * 日の上限の本文。refSource を渡したときだけ get_key_url に ?ref=<署名つき token> を付ける（2026-12-13・limit-ref.ts）。
 * 渡さない呼び手（決済の経路の 402 など）と、鍵（API_KEY_PEPPER）が無いときは今と同じ SIGNUP_URL。
 */
/**
 * 本文の最初の文。上限に当たった口の名前で言う（2026-12-14）。decision の 2 つの口は main と同じ文。
 * 数は config.ts だけ。page は /check のページ（枠は MCP の道具と同じ。?ref= の記号は c のまま）。
 */
/** One sentence for /check when the daily cap blocks the page (same pool as the countable MCP tools). */
export function keylessDailyCheckPageSharedPoolNote(): string {
  return `Key-less MCP tool calls from the same IP count toward these ${KEYLESS_DAILY_MCP_LIMIT} per UTC day, while the MCP tool check_x402_seller is not counted and GET /api/v1/check with the decision calls has its own ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} per UTC day.`;
}

export type LimitSurface = LimitRefSource | "page";

export function keylessDailyLimitLead(surface?: LimitSurface): string {
  if (surface === "c") {
    return `Free key-less seller checks (/api/v1/check) from this IP are limited to ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} per UTC day, counted together with key-less decision calls. `;
  }
  if (surface === "page") {
    return `Free key-less checks on the /check page from this IP are limited to ${KEYLESS_DAILY_MCP_LIMIT} per UTC day, counted together with key-less MCP tool calls. `;
  }
  if (surface === "m") {
    return `Free key-less MCP tool calls from this IP are limited to ${KEYLESS_DAILY_MCP_LIMIT} per UTC day, counted together with checks on the /check page (check_x402_seller is not counted). `;
  }
  return `Free keyless decisions for this IP are limited to ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} per UTC day. `;
}

export function keylessDailyLimitFields(payable = false, refSource?: LimitRefSource, surface: LimitSurface | undefined = refSource): {
  error: "keyless_daily_limit";
  limit: number;
  message: string;
  get_key_url: string;
  pro_keyless_url: string;
} {
  return {
    error: "keyless_daily_limit",
    limit: surface === "m" || surface === "page" ? KEYLESS_DAILY_MCP_LIMIT : KEYLESS_DAILY_CHECK_LIMIT,
    message:
      keylessDailyLimitLead(surface) +
      "Calls with a free API key (get_key_url) are not under this daily cap" +
      (payable ? ", or pay once for this request using the payment options in this response." : ".") +
      proKeylessLimitClause(),
    get_key_url: refSource ? signupUrlWithLimitRef(refSource) : SIGNUP_URL,
    pro_keyless_url: PRO_KEYLESS_PUBLIC_URL,
  };
}

/**
 * MCP の上限の結果にだけ足す欄（2026-12-30）。日の枠を掛けない REST の口と、枠が戻る時刻。
 * どの口に日の枠が無いかは gate.ts（keylessDailyHttpGate を呼ぶ route）が決め、tests/mcp-daily-limit-1230.test.ts が route の実物と照合する。
 * HTTP の 402・429 の本文は PAYMENT-REQUIRED と 1 バイトも違えられないので、そちらには足さない。
 */
export function keylessDailyMcpWayOn(now: Date): { resets_at: string; no_daily_limit: { use: string; call: string }[] } {
  return {
    resets_at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
    no_daily_limit: [
      { use: "find a seller", call: `GET ${SITE_URL}/api/v1/find?q=weather` },
      { use: "compare the 402 you hold", call: `POST ${SITE_URL}/api/v1/check/presign` },
      { use: "check a payment you made", call: `POST ${SITE_URL}/api/v1/after-pay` },
      { use: "check a seller over MCP", call: "check_x402_seller" },
    ],
  };
}

export const MCP_WAY_ON = "The count starts again at resets_at (00:00 UTC). no_daily_limit lists calls you can make now without a key. ";
