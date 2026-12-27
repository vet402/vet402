/**
 * Display only. Same public offer as src/lib/billing/pro-keyless-plan.ts:
 * 49 USDC, 30 days, x402 v2 exact on eip155:8453, no API key, no renewal.
 */
export declare const PRO_KEYLESS_BUY_URL = "https://vet402.com/api/v1/billing/pro/keyless";
/** What to do when vet402 answers `keyless_daily_limit`. */
export declare const KEYLESS_DAILY_LIMIT_HINT = "The free keyless limit for today is used up. Set VET402_API_KEY (free at https://vet402.com/signup) and try again, or call again after 00:00 UTC.";
export declare const PRO_KEYLESS_LIMIT_HINT = "Pay 49 USDC for 30 days of Pro with no API key at https://vet402.com/api/v1/billing/pro/keyless.";
