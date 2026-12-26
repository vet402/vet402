/** Escape for reason lines: printable ASCII key names from the seller declaration only. */
export function safeDeclaredKeyName(key: string): string {
  return key.replace(/[^\x20-\x7e]/g, "").trim();
}

/** Parenthetical after l2_mismatch when missing key names are on record. */
export function l2MismatchMissingKeysDetail(missingKeys: string[] | null | undefined): string | null {
  if (!Array.isArray(missingKeys) || missingKeys.length === 0) return null;
  const keys = missingKeys.map(safeDeclaredKeyName).filter((k) => k !== "");
  if (keys.length === 0) return "Key names were not recorded on the mismatch.";
  const head = keys.slice(0, 5).join(", ");
  const tail = keys.length > 5 ? `, +${keys.length - 5} more` : "";
  return `missing: ${head}${tail}`;
}
