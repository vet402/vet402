/**
 * The UTC day the current revision of the three legal pages goes live. Change this one line when it ships on another
 * day. Every date below, the sitemap and the tests follow it.
 */
export const LEGAL_REVISION_DAY = "2026-12-30";

/** Privacy policy alone ships on this day when only that page changes. */
export const LEGAL_PRIVACY_REVISION_DAY = "2026-12-31";

function legalRevisionDisplay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

const LEGAL_REVISION_DISPLAY = legalRevisionDisplay(LEGAL_REVISION_DAY);

/** ISO date for sitemap lastmod on /legal/terms (matches that page's Last updated line). */
export const LEGAL_TERMS_PRIVACY_LAST_MODIFIED = LEGAL_REVISION_DAY;

/** Human-readable revision date on the legal terms page. */
export const LEGAL_TERMS_PRIVACY_DISPLAY = LEGAL_REVISION_DISPLAY;

/** ISO date for sitemap lastmod on /legal/notice. */
export const LEGAL_NOTICE_LAST_MODIFIED = LEGAL_REVISION_DAY;

/** Human-readable revision date on the legal notice page. */
export const LEGAL_NOTICE_DISPLAY = LEGAL_REVISION_DISPLAY;

/** ISO date for sitemap lastmod on /legal/privacy (matches that page's Last updated line). */
export const LEGAL_PRIVACY_LAST_MODIFIED = LEGAL_PRIVACY_REVISION_DAY;

/** Human-readable revision date on the privacy policy page. */
export const LEGAL_PRIVACY_DISPLAY = legalRevisionDisplay(LEGAL_PRIVACY_REVISION_DAY);

/** Integrity Terms "A result is not for sale" copy switches on this instant (UTC). */
export const LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS = Date.parse("2026-12-27T00:00:00.000Z");