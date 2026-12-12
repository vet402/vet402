// ============================================================
// keylessDailyLimitFields を export する。
// 入口: keylessDailyLimitFields。
// ============================================================
import { SIGNUP_URL } from "@/lib/api/next-step";
import { PRO_KEYLESS_PUBLIC_URL, proKeylessLimitClause } from "@/lib/billing/pro-usdc-copy";
import { KEYLESS_DAILY_FREE_LIMIT } from "./config";

export function keylessDailyLimitFields(payable = false): {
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
    get_key_url: SIGNUP_URL,
    pro_keyless_url: PRO_KEYLESS_PUBLIC_URL,
  };
}