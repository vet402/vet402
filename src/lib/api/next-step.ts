// ============================================================
// 429 の本文に「次の一手」を足す（2026-11-29 valuation）。
//
// 本番 DB の実測（11/29）: 上限の 429 は `rate_limited` / `rate_limit_exceeded` の語だけで、
// 鍵の取り方も料金の上げ方も言わない行き止まりだった。`error` の語は変えない（SDK が読む）。
// 足すのは `message` と URL だけ。言ってよいのは、鍵で本当に変わる経路だけ。
// /api/v1/check の IP 枠は鍵があっても上がらない。案内は paid/check（次の関数）。
// ============================================================
import { freePlanDailyDecisionNote, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { mcpBucketCapPhrase } from "@/lib/mcp/public-limits";
import { prepaidConfigured } from "@/lib/billing/plans";
import { PAID_CHECK_API_PATH, paidCheckApiBaseUrl, paidCheckPriceAtomic } from "@/lib/paid-check/config";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import { SITE_URL } from "@/lib/site-url";
import { formatUsdcUnits } from "@/lib/util/usd";

export const SIGNUP_URL = `${SITE_URL}/signup`;
export const BILLING_URL = `${SITE_URL}/dashboard/billing`;
export const PRICING_URL = `${SITE_URL}/pricing`;

/**
 * 鍵ありの月次枠を使い切った 429 に足す欄。
 * 最上位（scale）には上げる先が無いので、upgrade_url を付けず「待つ」だけを言う（点検役の指摘・2026-11-29）。
 */
export function quotaExceededNextStep(
  limit: number,
  plan: string,
): { message: string; upgrade_url?: string; pricing_url: string } {
  const used = `Monthly quota of ${limit.toLocaleString("en-US")} lookups used.`;
  const prepaidTail = prepaidConfigured() ? " Add lookups on Billing." : "";
  if (plan === "scale") {
    return {
      message: `${used} Wait for the reset in Retry-After.${prepaidTail}`,
      pricing_url: PRICING_URL,
    };
  }
  return {
    message: `${used} Raise the plan on Billing, or wait for the reset in Retry-After.${prepaidTail}`,
    upgrade_url: BILLING_URL,
    pricing_url: PRICING_URL,
  };
}

/** Free の decision で、月の枠と今日の無料の decision の両方を使い切った 429 に足す欄。 */
export function dailyAndMonthlyUsedNextStep(limit: number): { message: string; upgrade_url: string; pricing_url: string } {
  return {
    message:
      `Monthly quota of ${limit.toLocaleString("en-US")} lookups used, and the free decision calls for this UTC day are used.` +
      ` Free decision calls start again at 00:00 UTC. Raise the plan on Billing for more.${prepaidConfigured() ? " Add lookups on Billing." : ""}`,
    upgrade_url: BILLING_URL,
    pricing_url: PRICING_URL,
  };
}

/** 鍵なしの resource decision が IP の毎分の枠に当たった 429 に足す欄。鍵ありはこの枠に掛からない。 */
export function keylessDecisionNextStep(perMinute: number): { message: string; get_key_url: string } {
  return {
    message: `Keyless decisions are limited to ${perMinute} a minute per IP. Retry after Retry-After, or send a free API key: keyed calls draw on a monthly quota instead of this limit.${freePlanDailyDecisionNote()}`,
    get_key_url: SIGNUP_URL,
  };
}

function paidCheckUsdcAmountLabel(): string {
  const label = formatUsdcUnits(paidCheckPriceAtomic());
  return label.startsWith("$") ? label.slice(1) : label;
}

function paidCheckNetworkLabel(): string {
  return BASE_CHAIN_ID === 8453 ? "Base" : `eip155:${BASE_CHAIN_ID}`;
}

/**
 * GET /api/v1/check が IP の毎分枠に当たった 429 に足す欄。鍵は枠を上げない。
 * 本文へこのオブジェクトを広げる。文面の回数は GET /api/v1/check の枠。
 */
export function checkIpRateLimitedNextStep(
  perMinute: number = keylessResolvePerMinute(),
): { message: string; paid_check_url: string; paid_check_price_usdc: string; paid_check_network: string } {
  const price = paidCheckUsdcAmountLabel();
  const network = paidCheckNetworkLabel();
  const paidUrl = paidCheckApiBaseUrl();
  return {
    message: `Seller checks are limited to ${perMinute} a minute per IP on GET /api/v1/check, and an API key does not raise this cap. Retry after Retry-After, or call GET ${PAID_CHECK_API_PATH} with the same url query for the same verdict without this cap (${price} USDC on ${network}). To apply your own block list there, pay with x402 and send your API key in the Authorization header.`,
    paid_check_url: paidUrl,
    paid_check_price_usdc: price,
    paid_check_network: network,
  };
}

/**
 * MCP の check_x402_seller が桶 mcp で 429 のとき、JSON-RPC の error.data に足す欄。
 * 回数と窓は mcpBucketLimit / mcpBucketWindowMs（MCP_RATE_PER_MIN があればその整数、無ければ既定。窓は定数）。
 * 価格・URL・network は checkIpRateLimitedNextStep と同じ。error.message は rate_limited のまま。
 * API キーはこの桶を上げない。publicRateLimit は IP だけで数え、鍵の照合はその後の日次枠だけに使う。check_x402_seller は日次枠の対象外。
 */
export function mcpCheckRateLimitedNextStep(): ReturnType<typeof checkIpRateLimitedNextStep> {
  const shared = checkIpRateLimitedNextStep();
  return {
    paid_check_url: shared.paid_check_url,
    paid_check_price_usdc: shared.paid_check_price_usdc,
    paid_check_network: shared.paid_check_network,
    message: `Seller checks on MCP check_x402_seller are limited to ${mcpBucketCapPhrase()} per IP, and an API key does not raise this cap. Retry after Retry-After, or call GET ${PAID_CHECK_API_PATH} with the same url query for the same verdict without this cap (${shared.paid_check_price_usdc} USDC on ${shared.paid_check_network}). To apply your own block list there, pay with x402 and send your API key in the Authorization header.`,
  };
}
