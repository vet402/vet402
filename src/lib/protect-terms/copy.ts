// Customer-facing Protect return copy (T1, T3, T4, J1). Internal match shape only.
import type { ProtectTermsMatch } from "./match";

export const PROTECT_RETURN_DOC = "https://vet402.com/docs/safe-pay#protect-return";
export const PROTECT_BUYER_TOOL_PHRASE = "vet402 Protect buyer tool";

/** Max UTF-8 bytes for a free check JSON that carries protect_terms (spec §1 9,000-byte line). */
export const CHECK_WITH_PROTECT_TERMS_MAX_BYTES = 9_900;

const KEYS_DECLARED = (n: number) =>
  n === 1 ? "1 required top-level JSON key" : `${n} required top-level JSON keys`;

export function protectTermsAsOfUtc(asOfMs: number): string {
  return new Date(asOfMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function protectTermsT1(match: ProtectTermsMatch): string {
  const keys = KEYS_DECLARED(match.requiredKeys.length);
  return (
    `Protect: an order of ${match.orderMinUsdc} to ${match.orderMaxUsdc} USDC on Base paid with the ${PROTECT_BUYER_TOOL_PHRASE} ` +
    "is returned to the payer when no valid delivery receipt arrives in time. " +
    "If the Protect judge is down or cannot send the return, it does not return by itself: " +
    "the payer can reclaim it from the deadline on, which is at most one hour after payment. " +
    "Protect can refuse an order in this range. " +
    `The seller declared ${keys}, listed in required_keys in the JSON. ` +
    "Any other payment to this URL is not covered. Wrong or poor content is not covered. " +
    `As of ${protectTermsAsOfUtc(match.asOfMs)}. How: ${PROTECT_RETURN_DOC}`
  );
}

export function protectTermsAbout(match: ProtectTermsMatch): string {
  const t1 = protectTermsT1(match);
  const afterColon = t1.startsWith("Protect:") ? t1.slice("Protect:".length).trimStart() : t1;
  const asOfIdx = afterColon.lastIndexOf("As of ");
  const core = asOfIdx >= 0 ? afterColon.slice(0, asOfIdx).trimEnd() : afterColon;
  return core.replace(/\s*How: https:\/\/vet402\.com\/docs\/safe-pay#protect-return\s*$/, "").trimEnd();
}

export const PROTECT_TERMS_T3 = `Protect: terms on record, for orders paid with the ${PROTECT_BUYER_TOOL_PHRASE} only`;

export const PROTECT_TERMS_T4 =
  "- `Protect` line: it covers only an order paid with the vet402 Protect buyer tool. Any other payment to that URL is not covered. The line changes no verdict.";

export type ProtectTermsPublic = {
  other_payments_covered: false;
  network: string;
  order_min_usdc: string;
  order_max_usdc: string;
  required_keys: string[];
  payer_can_reclaim_after_seconds_max: number;
  as_of: string;
  about: string;
};

export function protectTermsJ1(match: ProtectTermsMatch): ProtectTermsPublic {
  return {
    other_payments_covered: false,
    network: match.network,
    order_min_usdc: match.orderMinUsdc,
    order_max_usdc: match.orderMaxUsdc,
    required_keys: [...match.requiredKeys],
    payer_can_reclaim_after_seconds_max: match.payerCanReclaimAfterSecondsMax,
    as_of: protectTermsAsOfUtc(match.asOfMs),
    about: protectTermsAbout(match),
  };
}

/** First five J1 fields on find rows (names only in required_keys; no about). */
export function protectTermsFindPreview(match: ProtectTermsMatch): Pick<
  ProtectTermsPublic,
  "other_payments_covered" | "network" | "order_min_usdc" | "order_max_usdc" | "required_keys"
> {
  const j1 = protectTermsJ1(match);
  return {
    other_payments_covered: j1.other_payments_covered,
    network: j1.network,
    order_min_usdc: j1.order_min_usdc,
    order_max_usdc: j1.order_max_usdc,
    required_keys: j1.required_keys,
  };
}

export const FIND_NONE_WITH_PROTECT_TERMS = {
  reason: "none_with_protect_terms" as const,
  message:
    "No seller vet402 lists for this job has current vet402 Protect terms on record. Leave protect_supported out to see the others. Protect covers only orders paid with the vet402 Protect buyer tool, at any seller.",
};

export const FIND_PROTECT_TERMS_UNAVAILABLE = {
  error: "protect_terms_unavailable" as const,
  message:
    "vet402 could not read current Protect terms, so it cannot say which sellers have them. Retry in 5 minutes or leave protect_supported out.",
};