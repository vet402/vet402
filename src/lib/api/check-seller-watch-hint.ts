import { SITE_URL } from "@/lib/site-url";

/** Appended to MCP check_x402_seller and keyless GET /api/v1/check (existing keys unchanged). */
export const CHECK_SELLER_WATCH_HINT_TEXT =
  "A free API key can watch up to 3 seller hosts and get one email when payTo or the delivery verdict changes (plus your webhook if you subscribed).";

/** Digit 3 must match FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT (tests/watch-free-seller.test.ts). */
export const CHECK_SELLER_WATCH_HINT = {
  hint: CHECK_SELLER_WATCH_HINT_TEXT,
  url: `${SITE_URL}/docs/api#watchlist`,
} as const;

export type CheckSellerWatchHint = typeof CHECK_SELLER_WATCH_HINT;