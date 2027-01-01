const PUBLIC_CODES = [
  "seller_equivocation",
  "undecryptable_body",
  "rule_violation",
  "delivered_hash_mismatch",
  "declaration_mismatch",
] as const;

/** Every key returned_reasons can have. The output schema uses the same list. */
export const RETURNED_REASON_KEYS = [...PUBLIC_CODES, "other"] as const;

/** A fixed set of keys: the text after "rule_violation:" is the seller's own, and an unknown code counts as "other". */
export function bucketReturnedReasonCode(code: string): string {
  const key = code.trim().split(":", 1)[0] ?? "";
  return (PUBLIC_CODES as readonly string[]).includes(key) ? key : "other";
}
