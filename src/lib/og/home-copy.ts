/** Home opening copy. The visible sentences are the approved HOME lines. */

/** Heading, character for character. The page renders this as one run of text. */
export const HOME_H1 = "All-in-one API buying for AI agents";

/** Two-line hero. Underline wraps HOME_H1_UNDERLINE in the first line. */
export const HOME_H1_LINES = ["All-in-one API buying", "for AI agents"] as const;
export const HOME_H1_UNDERLINE = "All-in-one";

/** Document title. Inside the 60-character limit. */
export const HOME_OG_TITLE = HOME_H1;

/** One sentence. The long version lives below the fold and in /docs (owner 2026-12-27: say it short, details one click down). */
export const HOME_LEDE = "Pass a task and a budget: find and check APIs, buy from your wallet, then verify the payment.";
export const HOME_LEDE_LINES = ["Pass a task and a budget: find and check APIs,", "buy from your wallet, then verify the payment."] as const;

export const HOME_TRY_LINE = "Live x402 sellers. No key, no wallet, no payment.";

export const HOME_FIND_BUTTON = "Find a seller";
export const HOME_CHECK_BUTTON = "Check a seller";
export const HOME_CONNECT_BUTTON = "Connect your agent";
export const HOME_COPY_PROMPT_BUTTON = "Copy agent prompt";

/** Show the 17,000+ sentence only when the public settled-purchase count is at least this. */
export const HOME_SETTLED_CLAIM_MIN = 17_000;

/**
 * The page itself shows HOME_LEDE only. Search results, the share card and the agent card are read
 * without the page, so they also say who measured (vet402) and how much.
 */
export const HOME_BODY_WITHOUT_COUNT = `${HOME_LEDE} vet402 buys from x402 sellers first, with its own money.`;

/** Rounds down to the latest thousand for the hero claim (e.g. 18,160 → 18,000+). */
export function settledPurchaseClaimLabel(settled: number): string {
  const floored = Math.floor(settled / 1000) * 1000;
  return `${floored.toLocaleString("en-US")}+`;
}

function homeBodyWithCount(settled: number): string {
  return `${HOME_LEDE} vet402 has bought from x402 sellers ${settledPurchaseClaimLabel(settled)} times with its own money.`;
}

/** Body copy when the settled count qualifies for a thousands claim in metadata. */
export const HOME_BODY_WITH_COUNT = homeBodyWithCount(HOME_SETTLED_CLAIM_MIN);

/**
 * Static fallback with no count. The page, the meta description, and the share image
 * call homeBodyForSettledCount so the thousands claim appears only when the public count qualifies.
 */
export const HOME_OG_DESCRIPTION = HOME_BODY_WITHOUT_COUNT;

export const HOME_OG_IMAGE_ALT = `${HOME_OG_TITLE}. ${HOME_OG_DESCRIPTION}`;

export function homeBodyForSettledCount(settled: number | null): string {
  if (settled !== null && Number.isFinite(settled) && settled >= HOME_SETTLED_CLAIM_MIN) return homeBodyWithCount(settled);
  return HOME_BODY_WITHOUT_COUNT;
}
