/** Collapsible home sections (Protect, roadmap, FAQ). Wording from LP_COPY_v7 sections 8, 10, 11. */

export const HOME_PROTECT_LABEL = "In testing. Not open to outside buyers or sellers yet.";

export const HOME_PROTECT_BODY =
  "With Protect, the USDC for an order waits in a smart contract on Base until it is released to the seller or returned to the buyer.";

export const HOME_PROTECT_STEPS =
  "Held: the payment is locked for one order. Judged: the seller's signed delivery receipt is checked. If the content does not open, or lacks a field the seller promised, it fails only when the buyer's tool contests within 2 minutes of the receipt. Settled or returned: a pass pays the seller, a fail returns the USDC to the buyer.";

export const HOME_PROTECT_PROOF =
  "In vet402's own test on Dec 26, 2026 JST, the seller's server answered with an error (503), and $1 came back in full about 3 minutes after payment.";

/** The refund of that test on Base: 1 USDC from the Protect vault back to the buyer. */
export const HOME_PROTECT_PROOF_TX = "https://basescan.org/tx/0x104ab14a0b90e6fc9dbdc8d47949b1c8d2877e53d3a37da1c59389568ec282cf";

export const HOME_PROTECT_LIMITS =
  "Base only. Only sellers registered with vet402 Protect can be paid. Orders are $0.50 to $2, or up to $1 when the seller has no record. All open orders together stop at $50. The fee comes out of what the seller receives: 1%, at least $0.01. The quality of the content is not scored. If Base takes too long to confirm, an order that passed can still return to the buyer, and the seller is not paid. If no verdict is reached, the return takes about 28 minutes by design. The buyer's tool has to keep running, or bad content may not be contested in time.";

export const HOME_ROADMAP_NEXT = [
  "Pay for search and checks with USDC on Solana.",
  "See in one line why each search result was picked.",
  "Export your payments as a file for your accounts.",
  "When Protect returns a payment, buy from the next seller with what is left of the budget.",
  "Set up the wallet, limits and your AI app with one line.",
  "Protect: proof that the answer came from the seller's own server (zkTLS).",
  "Protect: a second judge for backup, then higher limits.",
] as const;

export const HOME_ROADMAP_LATER = [
  "Check that the numbers quoted in an answer match their source.",
  "Ask another agent for a job by name, inside a budget.",
  "Protect on Celo and Arc.",
  "Protect: a proof anyone can check that the judge followed its rules (ZK).",
  "Protect: private payments. Sellers can receive into a zERC20 balance.",
  "A payment page and invoices for shops.",
  "Protect: a different receiving address for each order.",
] as const;

export const HOME_ROADMAP_FOOTER = "Nothing on this list works yet.";
