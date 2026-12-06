/** Full-path x402 URL with a vet402 purchase record (ADVICE 1120 / FIX UX2 P0-2). */
export const HOME_PASTE_EXAMPLE_URL = "https://llm.gedx402.com/v1/chat/code";

/**
 * The home paste field's placeholder, also filled and checked by "Try an example".
 * It must be a full listing URL that returns a verdict. The old value (https://llm.gedx402.com/v1/chat)
 * was a shortened host path with no record, so a first visitor who typed it got the host's listings
 * and no verdict (trial feedback 2026-12-07 item 1). Picked from GET /api/v1/check on 2026-12-07:
 * ALLOW, 3 of 3 paid tests delivered, last one 3.6 days old (tier fresh).
 */
export const HOME_PASTE_PLACEHOLDER = "https://horizonpulse.dev/api/market/quote";

export const SITE_PASTE_CHECK_HREF = "https://vet402.com/#lp-paste-url";