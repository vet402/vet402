// ============================================================
// keylessDailyLimitFields を export する。
// 入口: keylessDailyLimitFields。
// ============================================================
import { SIGNUP_URL } from "@/lib/api/next-step";
import { PRO_KEYLESS_PUBLIC_URL, proKeylessLimitClause } from "@/lib/billing/pro-usdc-copy";
import { KEYLESS_DAILY_FREE_LIMIT } from "./config";
import { signupUrlWithLimitRef, type LimitRefSource } from "./limit-ref";

/**
 * 日の上限の本文。refSource を渡したときだけ get_key_url に ?ref=<署名つき token> を付ける（2026-12-13・limit-ref.ts）。
 * 渡さない呼び手（決済の経路の 402 など）と、鍵（API_KEY_PEPPER）が無いときは今と同じ SIGNUP_URL。
 */
/**
 * 本文の最初の文。上限に当たった口の名前で言う（2026-12-14）。decision の 2 つの口は main と同じ文。
 * 数は config.ts の KEYLESS_DAILY_FREE_LIMIT だけ。
 */
/** One sentence for /check when the daily cap blocks the page (same pool as decision + countable MCP tools). */
export function keylessDailyCheckPageSharedPoolNote(): string {
  const n = KEYLESS_DAILY_FREE_LIMIT;
  return `Key-less decision calls and MCP tool calls from the same IP count toward these ${n} per UTC day, while the MCP tool check_x402_seller is not counted.`;
}

export function keylessDailyLimitLead(surface?: LimitRefSource): string {
  const n = KEYLESS_DAILY_FREE_LIMIT;
  if (surface === "c") {
    return `Free key-less seller checks (/api/v1/check and the /check page) from this IP are limited to ${n} per UTC day, counted together with key-less decision calls. `;
  }
  if (surface === "m") {
    return `Free key-less MCP tool calls from this IP are limited to ${n} per UTC day, counted together with key-less decision and check calls (check_x402_seller is not counted). `;
  }
  return `Free keyless decisions for this IP are limited to ${n} per UTC day. `;
}

export function keylessDailyLimitFields(payable = false, refSource?: LimitRefSource, surface: LimitRefSource | undefined = refSource): {
  error: "keyless_daily_limit";
  limit: number;
  message: string;
  get_key_url: string;
  pro_keyless_url: string;
} {
  return {
    error: "keyless_daily_limit",
    limit: KEYLESS_DAILY_FREE_LIMIT,
    message:
      keylessDailyLimitLead(surface) +
      "Calls with a free API key (get_key_url) are not under this daily cap" +
      (payable ? ", or pay once for this request using the payment options in this response." : ".") +
      proKeylessLimitClause(),
    get_key_url: refSource ? signupUrlWithLimitRef(refSource) : SIGNUP_URL,
    pro_keyless_url: PRO_KEYLESS_PUBLIC_URL,
  };
}