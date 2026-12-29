// ============================================================
// CHECK_SELLER_WATCH_HINT_TEXT、CHECK_SELLER_WATCH_HINT、CheckSellerWatchHint、checkSellerWatchHint、withWatchHint を export する。
// 入口: CHECK_SELLER_WATCH_HINT_TEXT、CHECK_SELLER_WATCH_HINT、CheckSellerWatchHint、checkSellerWatchHint、withWatchHint。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";

const WATCHLIST_DOCS = `${SITE_URL}/docs/api#get-api-v1-watchlist`;
const SIGNUP_URL = `${SITE_URL}/signup`;

/** Appended to MCP check_x402_seller and keyless GET /api/v1/check (existing keys unchanged). */
export const CHECK_SELLER_WATCH_HINT_TEXT =
  `Get a free API key at ${SIGNUP_URL}, then POST to ${SITE_URL}/api/v1/watchlist with ` +
  `{"targetType":"seller","target":"<seller host>"} (Authorization: Bearer your key). ` +
  `A free key watches up to ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts and sends one email when payTo or the delivery verdict changes ` +
  "(plus your webhook if you subscribed). Docs: watchlist API.";

/** Digit 3 must match FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT (tests/watch-free-seller.test.ts). */
export const CHECK_SELLER_WATCH_HINT = {
  hint: CHECK_SELLER_WATCH_HINT_TEXT,
  url: WATCHLIST_DOCS,
  signupUrl: SIGNUP_URL,
  watchlistPostExample:
    `curl -sL -X POST -H "Authorization: Bearer $VET402_API_KEY" -H 'Content-Type: application/json' ` +
    `'${SITE_URL}/api/v1/watchlist' -d '{"targetType":"seller","target":"api.example.org"}'`,
  freeSellerHosts: FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT,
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
  if (hint) return current ? out : { ...out, watch: { ...hint } };
  if (!("watch" in out)) return out;
  const { watch: _drop, ...rest } = out as T & { watch?: unknown };
  void _drop;
  return rest as T;
}