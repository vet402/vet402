import { SIGNUP_URL } from "@/lib/api/next-step";
import { PRO_KEYLESS_PUBLIC_URL, proKeylessLimitClause } from "@/lib/billing/pro-usdc-copy";
import { KEYLESS_DAILY_FREE_LIMIT } from "./config";
import { signupUrlWithLimitRef, type LimitRefSource } from "./limit-ref";

/**
 * 日の上限の本文。refSource を渡したときだけ get_key_url に ?ref=<署名つき token> を付ける（2026-12-13・limit-ref.ts）。
 * 渡さない呼び手（決済の経路の 402 など）と、鍵（API_KEY_PEPPER）が無いときは今と同じ SIGNUP_URL。
 */
export function keylessDailyLimitFields(payable = false, refSource?: LimitRefSource): {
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
      `Free keyless decisions for this IP are limited to ${KEYLESS_DAILY_FREE_LIMIT} per UTC day. ` +
      "Calls with a free API key (get_key_url) are not under this daily cap" +
      (payable ? ", or pay once for this request using the payment options in this response." : ".") +
      proKeylessLimitClause(),
    get_key_url: refSource ? signupUrlWithLimitRef(refSource) : SIGNUP_URL,
    pro_keyless_url: PRO_KEYLESS_PUBLIC_URL,
  };
}