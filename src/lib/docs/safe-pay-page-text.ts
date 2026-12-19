// /docs/safe-pay の文（2026-12-06・SAFE_PAY A4 中継向けの手引き）。英語・事実だけ。特定の他社の名前を出さない。
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/protect/protect-reason-codes";

export const DOCS_SAFE_PAY_TITLE = "Pay safely from a payment runtime";
export const DOCS_SAFE_PAY_DESCRIPTION =
  "Add safePay or wrapFetchWithSafePay at the one place a payment runtime pays an x402 URL. vet402 checks the seller first, swaps in a seller with the same input shape when it stops a payment, and the payer's own wallet signs.";

/** What safePay does and does not do, as list items. */
export const SAFE_PAY_RULES: readonly string[] = [
  "vet402 checks the URL first. ALLOW pays it. WARN, BLOCK or no record stops the payment before a signature exists.",
  "After a stop, safePay tries the listings vet402 names for the same use, in vet402's order. It pays one on its own when the listing's inputShapeHash equals the checked listing's, so the same request fits both.",
  "An alternative is called with the original URL's query, so a request like ?address=0x... reaches the alternative with the same input. A query name the alternative already has keeps the original value.",
  "When the seller answers with no payment request at all (a 502 or 503, or no answer), safePay asks vet402 about the URL and tries the same alternatives. Nothing is signed for the seller that did not answer.",
  "Any other alternative comes back in alternatives with the reason (input_shape_unknown, input_shape_differs, network_differs, not_tried) for the runtime or its user to decide.",
  "At most one payment succeeds in a call. Once an answer arrives, nothing else is tried.",
  "When a payment was signed and the seller did not settle, safePay stops and counts that amount, so a retry cannot pay twice.",
  "maxUsd caps the total signed across the attempts in one call. spentUsd reports it.",
  "When vet402 cannot be read in time, the result is degraded and nothing more is signed.",
];

/** Public protect.reason_code list for /docs/safe-pay. Same definition as the implementation. */
export const SAFE_PAY_PROTECT_REASON_CODES_DOC = SAFE_PAY_PROTECT_REASON_CODES;

export const SAFE_PAY_KEEPS: readonly string[] = [
  "The key stays with the payer. safePay takes an account with signTypedData, and vet402 does not receive it.",
  "vet402 holds no funds. Money moves from the payer's wallet to the seller.",
  "vet402 stores no receipt and sends nothing to the seller. The runtime decides where receipts and refund requests go.",
];
