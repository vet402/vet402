// ============================================================
// 失敗の辞典の索引の表の 2 欄（金は動いたか・次にする事）。HTML と .md が同じ文を使う。
// 入口: INDEX_COLUMNS、INDEX_COLUMN_LABELS。各頁の lead と next を 1 行にした物で、頁より強く言わない。
// ============================================================
export const INDEX_COLUMN_LABELS = { money: "Did the money move?", next: "Next" } as const;

export const INDEX_COLUMNS: Record<string, { money: string; next: string }> = {
  "unexpected-settle-error": { money: "It may have. The code does not say.", next: "Run the authorization check before you sign again." },
  "settlement-pending": { money: "It may have, or it may still move.", next: "Look up the transaction hash and wait for a final result." },
  "invalid-exact-evm-nonce-already-used": { money: "It may have, with an earlier request.", next: "Find the transfer from your wallet before you sign again." },
  "payment-already-attempted": { money: "It may have, or it may still move.", next: "Run the authorization check, then read the seller's reason." },
  "settle-unconfirmed": { money: "It may have, without the content.", next: "Read paymentState, then check the chain." },
  "field-required": { money: "It may have. This can follow a settled payment.", next: "Check the chain before you pay for the corrected request." },
  "no-matching-payment-requirements": { money: "The answer alone does not say. Your signature still exists.", next: "Compare the current 402 with what you signed, then check the chain." },
  "invalid-exact-evm-payload-signature": { money: "The answer alone does not say. Your signature still exists.", next: "Check the chain, then fix the signing domain or the signer." },
  "invalid-exact-evm-payload-authorization-valid-before": { money: "It may have, with an earlier request.", next: "Check the chain. Sign again after it says EXPIRED UNUSED." },
  "insufficient-funds": { money: "It may have, with an earlier payment.", next: "Check the earlier payment before you add funds." },
  "payment-identifier-required": { money: "The answer alone does not say. Your signature still exists.", next: "Check the chain, then add the id." },
  "payment-signature-header-is-required": { money: "This request paid nothing if you had not signed yet.", next: "On a first request, read the terms. After a payment, check the chain." },
  "no-network-scheme-registered": { money: "This call signed nothing.", next: "Register a matching network, or pick another seller." },
};
