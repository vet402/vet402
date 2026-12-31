// ============================================================
// 失敗の辞典の索引の表の 2 欄（金は動いたか・次にする事）。HTML と .md が同じ文を使う。
// 入口: INDEX_COLUMNS、INDEX_COLUMN_LABELS。各頁の lead と next を 1 行にした物で、頁より強く言わない。
// ============================================================
export const INDEX_COLUMN_LABELS = { money: "Did the money move?", next: "Next" } as const;

/** エラー名の付かない時間切れ。専用の頁は無く、行の先は支払いの後の頁の節。 */
export const TIMED_OUT = {
  path: "/x402/x402-payment-timed-out-retry",
  hash: "",
  text: "Timed out, no answer",
  alsoSeenAs: ["timeout", "timed out", "AbortError", "TimeoutError", "ETIMEDOUT", "ECONNRESET", "fetch failed", "socket hang up"],
  short: "The paid request ended without an answer and without a transaction hash.",
  raisedBy: "Your HTTP client",
  money: "It may have, or it may still move.",
  next: "Run the authorization check. Sign again after it says EXPIRED UNUSED.",
} as const;

/** 本文に x402 のエラー名が無い 5xx。行の先は、ハッシュのある時と無い時の両方を書いた記事。 */
export const SERVER_ERROR = {
  path: "/blog/x402-paid-but-no-response",
  text: "HTTP 500 after paying",
  alsoSeenAs: ["HTTP 502", "HTTP 503", "HTTP 504", "Internal Server Error", "Bad Gateway", "Service Unavailable", "Gateway Timeout"],
  short: "The seller answered the paid request with a server error.",
  raisedBy: "The seller's server",
  money: "It may have, or it may still move.",
  next: "Look for a hash in PAYMENT-RESPONSE. With one, do not sign another payment. Without one, run the authorization check. Sign again after it says EXPIRED UNUSED.",
} as const;

export const INDEX_COLUMNS: Record<string, { money: string; next: string }> = {
  "unexpected-settle-error": { money: "It may have. The code does not say.", next: "Run the authorization check. Sign again after it says EXPIRED UNUSED." },
  "settlement-pending": { money: "It may have, or it may still move.", next: "Look up the transaction hash and wait for a final result." },
  "invalid-exact-evm-nonce-already-used": { money: "It may have, with an earlier request.", next: "Find the transfer from your wallet, then ask the seller for the result." },
  "payment-already-attempted": { money: "It may have, or it may still move.", next: "Run the authorization check, then read the seller's reason." },
  "settle-unconfirmed": { money: "It may have, without the content.", next: "Read paymentState, then check the chain." },
  "field-required": { money: "It may have. This can follow a settled payment.", next: "Check the chain. Pay for the corrected request after it says EXPIRED UNUSED." },
  "no-matching-payment-requirements": { money: "The answer alone does not say. Your signature still exists.", next: "Check the chain. Sign the new terms after it says EXPIRED UNUSED." },
  "invalid-exact-evm-payload-signature": { money: "The answer alone does not say. Your signature still exists.", next: "Check the chain. Fix the signer and sign again after it says EXPIRED UNUSED." },
  "invalid-exact-evm-payload-authorization-valid-before": { money: "It may have, with an earlier request.", next: "Check the chain. Sign again after it says EXPIRED UNUSED." },
  "insufficient-funds": { money: "It may have, with an earlier payment.", next: "Check the chain. Add funds after it says EXPIRED UNUSED." },
  "payment-identifier-required": { money: "The answer alone does not say. Your signature still exists.", next: "Check the chain. Add the id and sign again after it says EXPIRED UNUSED." },
  "payment-signature-header-is-required": { money: "This request paid nothing if you had not signed yet.", next: "On a first request, read the terms. After a payment, check the chain." },
  "no-network-scheme-registered": { money: "This call signed nothing.", next: "Register a matching network, or pick another seller." },
};
