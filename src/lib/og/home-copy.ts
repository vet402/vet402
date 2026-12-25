/** Home opening copy. The visible sentences are the approved HOME lines. */

/** Heading, character for character. The page renders this as one run of text. */
export const HOME_H1 = "Your agent's first x402 call should be one that delivers.";

/** The same sentence in two parts. They join with one space. The page does not break between them. */
export const HOME_H1_LINES = ["Your agent's first x402 call", "should be one that delivers."] as const;

/** Document title. 57 characters, inside the 60-character limit, same sentence as the heading. */
export const HOME_OG_TITLE = HOME_H1;

export const HOME_FIND_BUTTON = "Find an API that delivers";
export const HOME_CHECK_BUTTON = "Check a seller";

/** Show the 17,000+ sentence only when the public settled-purchase count is at least this. */
export const HOME_SETTLED_CLAIM_MIN = 17_000;

export const HOME_BODY_WITHOUT_COUNT =
  "vet402 has paid x402 sellers with its own money. Before your agent pays, match a delivered API.";

/** Rounds down to the latest thousand for the hero claim (e.g. 18,160 → 18,000+). */
export function settledPurchaseClaimLabel(settled: number): string {
  const floored = Math.floor(settled / 1000) * 1000;
  return `${floored.toLocaleString("en-US")}+`;
}

/** Body copy when the settled count is exactly at the minimum qualifying threshold (17,000). */
export const HOME_BODY_WITH_COUNT =
  `vet402 has paid x402 sellers ${settledPurchaseClaimLabel(HOME_SETTLED_CLAIM_MIN)} times with its own money. Before your agent pays, match a delivered API.`;

/**
 * Static fallback with no count. The page, the meta description, and the share image
 * call homeBodyForSettledCount so the thousands claim appears only when the public count qualifies.
 */
export const HOME_OG_DESCRIPTION = HOME_BODY_WITHOUT_COUNT;

export const HOME_OG_IMAGE_ALT = `${HOME_OG_TITLE} ${HOME_OG_DESCRIPTION}`;

export function homeBodyForSettledCount(settled: number | null): string {
  if (settled !== null && Number.isFinite(settled) && settled >= HOME_SETTLED_CLAIM_MIN) {
    return `vet402 has paid x402 sellers ${settledPurchaseClaimLabel(settled)} times with its own money. Before your agent pays, match a delivered API.`;
  }
  return HOME_BODY_WITHOUT_COUNT;
}
