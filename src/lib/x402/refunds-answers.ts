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
  "The merchant may have the money, so check whether the payment settled before the agent signs another one. An empty success answer counts as a served call: under the exact scheme it settles, and the money comes back only if the seller sends it. If the call failed with an error under the exact scheme's default flow, it is not settled and the agent has not been charged, but the seller can still settle the signed payment until its validBefore time. Under auth-capture, the seller can void a hold or refund a captured payment. After the capture deadline, the buyer can reclaim a hold the seller did not capture.";
