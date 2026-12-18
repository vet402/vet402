// Static seller-code audit rule catalog. Public-facing fix strings: vet402 or I, no we/our/us.
export type AuditSeverity = "high" | "medium" | "low";

export type AuditRuleMeta = {
  id: string;
  severity: AuditSeverity;
  /** One line: what to change. */
  fix: string;
  learnMoreUrl: string;
};

const FIX_FIRST = "https://vet402.com/sellers/fix-first";
const SELLER_CI = "https://vet402.com/docs/seller-ci";
const METHODOLOGY = "https://vet402.com/observatory/methodology";

export const AUDIT_RULES: readonly AuditRuleMeta[] = [
  {
    id: "settle_before_validation",
    severity: "high",
    fix: "Reject bad input before settle runs. Return 400, 405 or 422 only on the unpaid request, or before vet402 would sign.",
    learnMoreUrl: FIX_FIRST,
  },
  {
    id: "eip712_extra_missing",
    severity: "high",
    fix: 'Add extra.name and extra.version on each EVM accept (Base USDC needs "USD Coin" and "2").',
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "nonce_reuse_unprotected",
    severity: "high",
    fix: "Track used payment nonces (or authorization salts) and answer payment_already_used before serving the body twice.",
    learnMoreUrl: FIX_FIRST,
  },
  {
    id: "body_before_payment_gate",
    severity: "high",
    fix: "Run the x402 payment gate before the handler returns the paid response body.",
    learnMoreUrl: FIX_FIRST,
  },
  {
    id: "resource_not_bound",
    severity: "medium",
    fix: "Bind each payment to the URL and method the client called. Set resource to that URL or check it after verify.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "pricing_from_request",
    severity: "high",
    fix: "Take payTo, asset, network and amount from catalog or env, not from the incoming request.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "testnet_left_in_config",
    severity: "medium",
    fix: "Remove testnet network ids and test assets from production route config. Offer mainnet accepts for mainnet buyers.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "post_input_undeclared",
    severity: "medium",
    fix: "Declare POST input (bazaar.info.input or outputSchema) on paid POST routes so buyers know what to send.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "resource_url_mismatch",
    severity: "medium",
    fix: "Make the 402 resource URL match the route path the client calls.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "facilitator_verify_ignored",
    severity: "high",
    fix: "Read facilitator verify (isValid or equivalent) before settle and before returning the paid body.",
    learnMoreUrl: FIX_FIRST,
  },
  {
    id: "settle_failure_still_serves",
    severity: "high",
    fix: "On settle failure or timeout, do not return the paid payload. Return an error and keep a refund path.",
    learnMoreUrl: FIX_FIRST,
  },
  {
    id: "validate_before_402",
    severity: "medium",
    fix: "Ask for payment with HTTP 402 before rejecting an empty POST body with 400 or 422.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "payto_burn_or_zero",
    severity: "high",
    fix: "Set payTo to the seller wallet, not the zero address or a burn address.",
    learnMoreUrl: METHODOLOGY,
  },
  {
    id: "amount_not_integer_string",
    severity: "medium",
    fix: "Send amount as a positive integer string in atomic units, not a decimal dollar amount.",
    learnMoreUrl: METHODOLOGY,
  },
];

const META_BY_ID = new Map(AUDIT_RULES.map((r) => [r.id, r]));

export function ruleMeta(id: string): AuditRuleMeta | undefined {
  return META_BY_ID.get(id);
}

export const SELLER_CI_LINT_DOC = SELLER_CI;