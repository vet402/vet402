/** Full-path x402 URL with a vet402 purchase record (ADVICE 1120 / FIX UX2 P0-2). */
export const HOME_PASTE_EXAMPLE_URL = "https://llm.gedx402.com/v1/chat/code";

/**
 * The home paste field's placeholder, also filled and checked by "Try an example".
 * It must be a full listing URL that returns a verdict. The old value (https://llm.gedx402.com/v1/chat)
 * was a shortened host path with no record, so a first visitor who typed it got the host's listings
 * and no verdict (trial feedback 2026-12-07 item 1). Picked from GET /api/v1/check on 2026-12-27:
 * ALLOW, 4 of 4 paid tests delivered in 30 days. It is bought again as part of the regular runs, so the record stays recent.
 */
export const HOME_PASTE_PLACEHOLDER = "https://api.webintel-api.workers.dev/api/search/reuters-articles";

export const SITE_PASTE_CHECK_HREF = "https://vet402.com/#lp-paste-url";