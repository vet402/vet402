/** Collapsible home sections (Protect, roadmap, FAQ). Wording from LP_COPY_v7 sections 8, 10, 11. */

export const HOME_PROTECT_LABEL = "In testing. Not open to outside buyers or sellers yet.";

export const HOME_PROTECT_HEADING = "Pay when it delivers. Get it back when it fails.";

export const HOME_PROTECT_BODY =
  "With Protect, the USDC for an order waits in a smart contract on Base until it is released to the seller or returned to the buyer.";

export const HOME_PROTECT_STEPS =
  "Held: the payment is locked for one order. Judged: the seller's signed delivery receipt is checked. If the content does not open, or lacks a field the seller promised, it fails only when the buyer's tool contests within 2 minutes of the receipt. Settled or returned: a pass pays the seller, a fail returns the USDC to the buyer.";

export const HOME_PROTECT_PROOF =
  "In vet402's own test on Dec 26, 2026 JST, the seller's server answered with an error (503), and $1 came back in full about 3 minutes after payment.";

export const HOME_PROTECT_LIMITS =
  "Base only. Only sellers registered with vet402 Protect can be paid. Orders are $0.50 to $2, or up to $1 when the seller has no record. All open orders together stop at $50. The fee comes out of what the seller receives: 1%, at least $0.01. The quality of the content is not scored. If Base takes too long to confirm, an order that passed can still return to the buyer, and the seller is not paid. If no verdict is reached, the return takes about 28 minutes by design. The buyer's tool has to keep running, or bad content may not be contested in time.";

export const HOME_ROADMAP_NEXT = [
  "Pay for search and checks with USDC on Solana.",
  "See in one line why each search result was picked.",
  "Export your payments as a file for your accounts.",
  "When Protect returns a payment, buy from the next seller with what is left of the budget.",
  "Protect: a different receiving address for each order.",
  "Protect: a second judge for backup, then higher limits.",
] as const;

export const HOME_ROADMAP_LATER = [
  "Check that the numbers quoted in an answer match their source.",
  "Ask another agent for a job by name, inside a budget.",
  "Payment proofs that can be withdrawn.",
  "Protect on Celo and Arc.",
] as const;

export const HOME_ROADMAP_FOOTER = "Nothing on this list works yet.";

export const HOME_FAQ = [
  {
    q: "Does vet402 hold my money?",
    a: "Outside Protect, no. Your agent pays the seller from your own wallet. With Protect, the USDC waits in a smart contract, and vet402's judge decides whether it goes to the seller or back to the buyer.",
  },
  {
    q: "Does ALLOW mean I will get what I want?",
    a: "It means vet402 paid and got an answer. vet402 does not judge how good the answer is.",
  },
  {
    q: "What if a seller has no record?",
    a: "vet402 says so. You decide whether your agent may pay.",
  },
  {
    q: "Can I get a refund through vet402?",
    a: "Outside Protect, no. A payment that reached a seller is between you and the seller. vet402 gives you a statement to send them.",
  },
] as const;

export const HOME_SEARCH_WALLET_FAQ =
  "Search that fits your wallet: filter find results with pay_network, pay_asset, and a max price when those query fields are sent together.";

export const HOME_NO_DOUBLE_PAY =
  "No double payment: vet402 tools avoid signing the same request twice while a payment is unresolved. See the SDK and MCP README for the exact paths and limits.";

export const HOME_WATCH_SELLERS =
  "Watch your sellers: with an API key, vet402 can email you when a seller host's receiving address or delivery verdict changes. The free plan covers a limited number of seller hosts.";