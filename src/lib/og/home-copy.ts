/** Home opening copy. The visible sentences are the approved HOME lines. */

/** Heading, character for character. The page renders this as one run of text. */
export const HOME_H1 = "All-in-one API buying for AI agents";

/** Two-line hero. Underline wraps HOME_H1_UNDERLINE in the first line. */
export const HOME_H1_LINES = ["All-in-one API buying", "for AI agents"] as const;
export const HOME_H1_UNDERLINE = "All-in-one";

/** Document title. Inside the 60-character limit. */
export const HOME_OG_TITLE = HOME_H1;

export const HOME_EYEBROW = "For developers whose agents buy";

export const HOME_LEDE =
  "Name a job and a budget. Your agent finds a seller that has delivered, pays from your own wallet, and checks where the money went.";

export const HOME_TRY_LINE = "No key and no wallet needed to try.";

export const HOME_FIND_BUTTON = "Find a seller";
export const HOME_CHECK_BUTTON = "Check a seller";
export const HOME_CONNECT_BUTTON = "Connect your agent";
export const HOME_TRY_JOB_BUTTON = "Try a job";

/** Show the 17,000+ sentence only when the public settled-purchase count is at least this. */
export const HOME_SETTLED_CLAIM_MIN = 17_000;

export const HOME_BODY_WITHOUT_COUNT = HOME_LEDE;

/** Rounds down to the latest thousand for the hero claim (e.g. 18,160 → 18,000+). */
export function settledPurchaseClaimLabel(settled: number): string {
  const floored = Math.floor(settled / 1000) * 1000;
  return `${floored.toLocaleString("en-US")}+`;
}

/** Body copy when the settled count qualifies for a thousands claim in metadata. */
export const HOME_BODY_WITH_COUNT = HOME_LEDE;

/**
 * Static fallback with no count. The page, the meta description, and the share image
 * call homeBodyForSettledCount so the thousands claim appears only when the public count qualifies.
 */
export const HOME_OG_DESCRIPTION = HOME_BODY_WITHOUT_COUNT;

export const HOME_OG_IMAGE_ALT = `${HOME_OG_TITLE} ${HOME_OG_DESCRIPTION}`;

export function homeBodyForSettledCount(_settled: number | null): string {
  return HOME_LEDE;
}
