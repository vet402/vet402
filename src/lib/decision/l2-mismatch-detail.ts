/**
 * A key name the seller declared, shown inside vet402's own reason text. Agents read that text, so only a plain
 * identifier is shown: a "key" that is a sentence, a link or markup is counted but never printed.
 */
const PLAIN_KEY = /^[A-Za-z0-9_$.-]{1,40}$/;
const SHOWN = 5;

/** Parenthetical after l2_mismatch when missing key names are on record. */
export function l2MismatchMissingKeysDetail(missingKeys: string[] | null | undefined): string | null {
  if (!Array.isArray(missingKeys) || missingKeys.length === 0) return null;
  const shown = missingKeys.filter((k) => typeof k === "string" && PLAIN_KEY.test(k)).slice(0, SHOWN);
  if (shown.length === 0) return `${missingKeys.length} declared ${missingKeys.length === 1 ? "key is" : "keys are"} missing`;
  const rest = missingKeys.length - shown.length;
  return `missing: ${shown.join(", ")}${rest > 0 ? `, +${rest} more` : ""}`;
}
