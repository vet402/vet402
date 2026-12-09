import { SITE_URL } from "@/lib/site-url";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";

/** Appended to MCP check_x402_seller and keyless GET /api/v1/check (existing keys unchanged). */
export const CHECK_SELLER_WATCH_HINT_TEXT =
  "A free API key can watch up to 3 seller hosts and get one email when payTo or the delivery verdict changes (plus your webhook if you subscribed).";

/** Digit 3 must match FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT (tests/watch-free-seller.test.ts). */
export const CHECK_SELLER_WATCH_HINT = {
  hint: CHECK_SELLER_WATCH_HINT_TEXT,
  url: `${SITE_URL}/docs/api#get-api-v1-watchlist`,
} as const;

export type CheckSellerWatchHint = typeof CHECK_SELLER_WATCH_HINT;

/** The hint promises a free seller watch, so it ships only while seller watches are open
 *  (PAID_CHANGE_NOTIFY=1). With the flag off the answer stays exactly as before. */
export function checkSellerWatchHint(): CheckSellerWatchHint | undefined {
  return paidChangeNotifyEnabled() ? CHECK_SELLER_WATCH_HINT : undefined;
}

/** Adds the hint when open; removes a stored one when closed (cached answers may carry it). */
export function withWatchHint<T extends object>(out: T): T & { watch?: { hint: string; url: string } } {
  const hint = checkSellerWatchHint();
  const current = (out as { watch?: { hint: string; url: string } }).watch;
  if (hint) return current ? out : { ...out, watch: { hint: hint.hint, url: hint.url } };
  if (!("watch" in out)) return out;
  const { watch: _drop, ...rest } = out as T & { watch?: unknown };
  void _drop;
  return rest as T;
}
