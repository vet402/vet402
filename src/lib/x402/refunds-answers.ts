/** 頁の最初の 1 文。auth-capture の refund と、EVM と Solana の exact に返金の操作が無いことは x402 の仕様（specs/schemes、commit ea17e75）で確かめた。 */
export const REFUNDS_LEAD_ANSWER =
  "An x402 payment can be refunded when the scheme or the seller provides for it: auth-capture defines a refund from the seller's side, while a settled exact payment on Base or Solana comes back only if the seller sends it.";

/** Q12 of the AI citation check. The refunds page prints this sentence under the title, and the FAQ answer starts with it. */
export const REFUNDS_Q12_LEAD =
  "Keep the transaction hash and the response, and read the scheme in the 402 you paid.";

export const REFUNDS_Q12_ANSWER =
  `${REFUNDS_Q12_LEAD} Under exact with the default flow, a call whose handler failed is not settled, so check on chain whether the transfer settled. Under auth-capture, ask the seller to void or refund, and once the capture deadline passes on a hold the seller did not capture, the buyer can reclaim it. Under an upfront exact payment the transfer is final, and any refund is up to the seller. vet402 does not refund payments. It records what came back when it paid each seller, so the next payment can be checked first.`;

/** The question as people type it into search (Search Console, 2026-12-31: shown near position 7 with no click). Heading and answer on the refunds page. */
export const REFUNDS_NOTHING_BACK_QUESTION =
  "What happens if an AI agent pays for an API call and the merchant returns nothing?";

export const REFUNDS_NOTHING_BACK_ANSWER =
  "It depends on whether the payment settled on chain. If it settled under the exact scheme, the seller has the money, and it comes back only if the seller sends it. If it has not settled, the agent has not been charged yet, but the signed payment can still go through until it expires. Under auth-capture, a hold the seller never captured can be reclaimed by the buyer once the capture deadline passes.";
