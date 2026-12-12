<<<<<<< HEAD
import { KEYLESS_DAILY_FREE_LIMIT, keylessDailyEnabled, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { paidCheckRails } from "@/lib/paid-check/config";

=======
// ============================================================
// PRICING_OG_TITLE、PRICING_OG_DESCRIPTION を export する。
// 入口: PRICING_OG_TITLE、PRICING_OG_DESCRIPTION。
// ============================================================
>>>>>>> 0e2b42d1 (Add module headers to src/lib/og files that start with code.)
export const PRICING_OG_TITLE = "vet402 pricing: free x402 seller checks, paid limits";
// 2026-12-14: 鍵なしの /api/v1/check は 1 IP・1 UTC 日あたり KEYLESS_DAILY_FREE_LIMIT 回まで無料、その先は 1 回 overagePriceAtomic の 402。
// 数と値段は keyless-daily/config.ts から作る（旗が閉じていれば書かない）。
export const PRICING_OG_DESCRIPTION =
  "vet402 access tiers: free x402 seller checks without a key" +
  (keylessDailyEnabled()
    ? ` (the first ${KEYLESS_DAILY_FREE_LIMIT} per IP each UTC day, then ${paidCheckRails().base !== null ? `${overagePriceUsdcLabel()} USDC each with HTTP 402` : "HTTP 429"} for a URL with a verdict)`
    : "") +
  ". Paid plans add more watched agents and wallets, more webhook endpoints, the score history API, and more lookups per month.";