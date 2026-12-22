// Static seller-code audit rule catalog. Public-facing fix strings: vet402 or I, no we/our/us.
export type AuditSeverity = "high" | "medium" | "low";

export type AuditRuleMeta = {
  id: string;
  severity: AuditSeverity;
  /** One line: what goes wrong for the buyer or the seller when the rule is right. */
  whatHappens: string;
  /** One line: what to change. */
  fix: string;
  learnMoreUrl: string;
  /** Key on /sellers/fix-first when vet402 purchase failures align with this static rule. */
  fixFirstKey?: string;
  /** Retired id kept for SARIF history; findings use supersededBy rules instead. */
  supersededBy?: readonly string[];
};

const FIX_FIRST = "https://vet402.com/sellers/fix-first";
const SELLER_CI = "https://vet402.com/docs/seller-ci";
const METHODOLOGY = "https://vet402.com/observatory/methodology";

export const AUDIT_RULES: readonly AuditRuleMeta[] = [
  {
    id: "settle_before_validation",
    severity: "high",
    whatHappens: "The buyer is charged first and can then get a 400, 405 or 422 with no content.",
    fix: "Reject bad input before settle runs. Return 400, 405 or 422 on the unpaid request, or before the buyer signs.",
    learnMoreUrl: FIX_FIRST,
    fixFirstKey: "settled_then_rejected",
  },
  {
    id: "eip712_extra_missing",
    severity: "high",
    whatHappens: "The buyer wallet cannot build the token signature domain, so its signed payment can be refused.",
    fix: 'Add extra.name and extra.version on each EVM accept (Base USDC needs "USD Coin" and "2").',
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "claim_malformed",
  },
  {
    id: "nonce_reuse_unprotected",
    severity: "high",
    whatHappens: "The same signed payment can be sent twice and the paid content served twice for one charge.",
    fix: "Track used payment nonces (or authorization salts) and answer payment_already_used before serving the body twice.",
    learnMoreUrl: FIX_FIRST,
    fixFirstKey: "payment_refused",
  },
  {
    id: "body_before_payment_gate",
    severity: "high",
    whatHappens: "The paid content can be returned to a caller who has not paid.",
    fix: "Run the x402 payment gate before the handler returns the paid response body.",
    learnMoreUrl: FIX_FIRST,
    fixFirstKey: "free_200",
  },
  {
    id: "resource_not_bound",
    severity: "medium",
    whatHappens: "A payment made for one URL can be used on another URL of the same seller.",
    fix: "Bind each payment to the URL and method the client called. Set resource to that URL or check it after verify.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "price_mismatch",
  },
  {
    id: "payto_from_request",
    severity: "high",
    whatHappens: "The caller can choose the wallet that gets paid.",
    fix: "Set payTo from seller config or env. Do not read it from the req body, query, params, headers or parsed JSON on the request.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "payto_mismatch",
  },
  {
    id: "price_from_request",
    severity: "high",
    whatHappens: "The caller can choose the price, the token or the chain.",
    fix: "Set amount, maxAmountRequired, price, asset and network from catalog or env. Do not read them from the incoming request.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "price_mismatch",
  },
  {
    id: "pricing_from_request",
    severity: "high",
    whatHappens: "The caller can choose the price or the wallet that gets paid.",
    fix: "Retired rule id. Use payto_from_request and price_from_request: bind payTo and price in seller code and do not read them from the request.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "price_mismatch",
    supersededBy: ["payto_from_request", "price_from_request"],
  },
  {
    id: "testnet_left_in_config",
    severity: "medium",
    whatHappens: "A buyer on mainnet cannot pay, or the seller accepts test tokens that have no value.",
    fix: "Remove testnet network ids and test assets from production route config. Offer mainnet accepts for mainnet buyers.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "post_input_undeclared",
    severity: "medium",
    whatHappens: "Buyers do not know which body to send, so they can pay and get an input error.",
    fix: "Declare POST input (bazaar.info.input or outputSchema) on paid POST routes so buyers know what to send.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "seller_fixable_input",
  },
  {
    id: "resource_url_mismatch",
    severity: "medium",
    whatHappens: "The 402 names a different URL from the one called, so a careful buyer refuses to pay.",
    fix: "Make the 402 resource URL match the route path the client calls.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "price_mismatch",
  },
  {
    id: "facilitator_verify_ignored",
    severity: "high",
    whatHappens: "A payment that failed verification can still be treated as paid.",
    fix: "Read facilitator verify (isValid or equivalent) before settle and before returning the paid body.",
    learnMoreUrl: FIX_FIRST,
    fixFirstKey: "settled_then_rejected",
  },
  {
    id: "settle_failure_still_serves",
    severity: "high",
    whatHappens: "Content goes out although the money did not arrive.",
    fix: "On settle failure or timeout, do not return the paid payload. Return an error and keep a refund path.",
    learnMoreUrl: FIX_FIRST,
    fixFirstKey: "accepted_not_delivered",
  },
  {
    id: "validate_before_402",
    severity: "medium",
    whatHappens: "An unpaid probe gets a 400 or 422 in place of the 402, so buyers and catalogs cannot read the price.",
    fix: "Ask for payment with HTTP 402 before rejecting an empty POST body with 400 or 422.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "no_402",
  },
  {
    id: "payto_burn_or_zero",
    severity: "high",
    whatHappens: "Payments go to an address nobody controls and cannot be recovered.",
    fix: "Set payTo to the seller wallet. The zero address and burn addresses cannot be recovered.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "payto_mismatch",
  },
  {
    id: "amount_not_integer_string",
    severity: "medium",
    whatHappens: "The amount is read in atomic units, so a decimal value is rejected or read as the wrong price.",
    fix: "Send amount as a positive integer string in atomic units. A decimal dollar amount is wrong.",
    learnMoreUrl: METHODOLOGY,
    fixFirstKey: "price_mismatch",
  },
];

const META_BY_ID = new Map(AUDIT_RULES.map((r) => [r.id, r]));

const LEGACY_PRICING_ID = "pricing_from_request";
const PRICING_SUCCESSORS = ["payto_from_request", "price_from_request"] as const;

/** Expand a configured rule id (ignore list, fail-on, SARIF filters) to ids used by the scanner. */
export function expandAuditRuleFilter(ruleId: string): readonly string[] {
  if (ruleId === LEGACY_PRICING_ID) return PRICING_SUCCESSORS;
  return [ruleId];
}

/** True when a finding satisfies a configured rule id, including the retired pricing alias. */
export function auditFindingMatchesRule(findingId: string, filterRuleId: string): boolean {
  if (filterRuleId === findingId) return true;
  if (filterRuleId === LEGACY_PRICING_ID) {
    return findingId === LEGACY_PRICING_ID || (PRICING_SUCCESSORS as readonly string[]).includes(findingId);
  }
  return false;
}

export function legacyPricingRuleId(): string {
  return LEGACY_PRICING_ID;
}

export function ruleMeta(id: string): AuditRuleMeta | undefined {
  return META_BY_ID.get(id);
}

export const SELLER_CI_LINT_DOC = SELLER_CI;