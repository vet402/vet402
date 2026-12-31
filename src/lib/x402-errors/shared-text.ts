// ============================================================
// 失敗の辞典の全頁で同じ文（確かめる手順の前後）。HTML と .md が同じ文を使う。
// 入口: MONEY_CHECK、INDEX_TEXT、x402ErrorTitle、x402ErrorDescription。
// 意味は /docs/after-payment と packages/sdk/README.md「Before retrying a failed payment」に合わせる。
// ============================================================
import type { X402Error } from "./catalog";

export const MONEY_CHECK = {
  heading: "Did the money move?",
  intro: "These commands read public data. They do not sign and do not pay.",
  paste:
    "To run a check, save the whole block with a text editor as check.sh and run sh check.sh. Pasting also works in zsh with bracketed paste, but the bash and sh of a Mac can mix the lines. The checks need python3. Without it, treat the payment as open and do not sign again. Run the check on a machine that has it. If the check keeps saying that the chain gave no answer, your python3 may lack certificates. The python.org version for Mac installs them with Install Certificates.command.",
  authorization: {
    title: "Authorization check",
    before:
      "Use this for an exact payment with payload.authorization (EIP-3009), in USDC on Base, Base Sepolia, Arbitrum, Avalanche, Celo or Arc, or in USD1 on BNB Chain. Paste the PAYMENT-SIGNATURE value you sent on the line above END_OF_PAYMENT, in place of the whole sample. Paste it as it is and do not decode it first. If yours has a quote mark or a brace, do not paste it, because decoded text can hold a seller's words. The signature stays on your machine, and a public RPC gets the token address, from and nonce. Your shell history, or an agent's log, keeps the pasted value, and whoever reads it can submit that payment until validBefore.",
    after:
      "Compare the first output line with the payment you signed, because a nonce you did not sign also reads as unused. The check takes the time from the last finalized block, which can be more than 30 minutes old, so STILL OPEN can outlast validBefore. Permit2, Circle Gateway, x402 v1 and other tokens read as UNREADABLE. For v1 and Permit2, wait until validBefore or deadline has passed, and 10 minutes more. Do the same when the chain keeps giving no answer. The first output line shows validBefore for v1 in Unix seconds, and deadline is in the payment your client built. Then look in the paying wallet's token transfers, in the explorer of that network, for the signed amount to the seller's payTo. If it is there, the payment settled. If it is not there by then, you can sign again. For a Circle Gateway payment, ask the seller or Circle before you sign again. Do the same if accepted.extra.name in your header is missing or is another name than the token's. For Solana, use the Solana check.",
  },
  transaction: {
    title: "Transaction check",
    before:
      "Use this when you have the PAYMENT-RESPONSE header, or a transaction hash from your wallet's transfers. For the header, paste its value on the empty line above END_OF_RESPONSE as it is, and do not decode it first. For a hash, replace the sample network and hash. If a value has a quote mark or a space, do not paste it. No API key is needed.",
    after:
      "HTTP 504 or temporarily_unavailable says nothing about the payment. Wait 30 seconds and run it again. unsupported_network means vet402 does not read that chain. Otherwise read payment.status. confirmed means the transaction succeeded on chain, failed means it did not, and not_found means not found yet, so check again later. Then compare from, to and amount with what you signed. vet402 did not see the response your wallet received.",
  },
  solana: {
    title: "Solana check",
    steps: [
      "On Solana there is no authorization to read. The payment is a transaction with a blockhash, and often a memo.",
      "Wait at least 5 minutes after you signed. A node that has not seen the blockhash yet also answers false, so an early false proves nothing.",
      "Then call isBlockhashValid for the blockhash you signed with. While it answers true, the payment can still settle, so wait.",
      "Once it answers false, call getSignaturesForAddress for the paying wallet. Look for an entry with err null that carries your payment's memo, and open the entries since you signed to look for a transfer to the seller's payTo. If there is one, the payment settled.",
      "Sign again after these three are true: 5 minutes have passed, the blockhash is no longer valid, and no such entry or transfer exists.",
    ],
  },
  solanaUrl: "https://github.com/vet402/vet402/blob/main/packages/sdk/README.md#before-retrying-a-failed-payment",
} as const;

/** 番号も見出しも無い時間切れ（/docs/after-payment の節）。結果の語は AUTHORIZATION_CHECK が出す 4 つ。 */
export const TIMED_OUT_TEXT = {
  first:
    "The paid call ended with no answer, no PAYMENT-RESPONSE header and no transaction hash. An HTTP 500 or another error answer without that header leaves you in the same place. The signed payment can still settle until it expires, so do not sign another one yet.",
  order:
    "On USDC and other EIP-3009 tokens, sign again after two things, in this order. First validBefore passes. Then a finalized block dated after it shows authorizationState false for your address and the nonce. A false read before that says the payment is still open. The check below reads both from the same block.",
  results: [
    { word: "USED", means: "The money moved, or the nonce was cancelled. Do not pay again. Find the transfer in your wallet's token transfers, and send its hash to POST /api/v1/after-pay." },
    { word: "STILL OPEN", means: "Nothing has settled yet, and it still can. Wait for the seconds it prints and run it again." },
    { word: "EXPIRED UNUSED", means: "This payment did not settle and no longer can. You can sign a new one." },
    { word: "UNREADABLE", means: "The check could not tell. Do not sign on this result. Read the text below." },
  ],
} as const;

export const INDEX_TEXT = {
  lead: "Find the error text you got and open its page. Before you sign another payment after an x402 error, check on chain whether the first one already moved the money.",
  filterLabel: "Paste part of the error, or the whole response",
  filterNote: "The text you paste stays in this browser.",
  none: "No page here matches that text. If it says settlement_failed, paste the PAYMENT-RESPONSE header into the transaction check on the unexpected_settle_error page and look up the errorReason it prints. The authorization check on the same page also works for errors that are not listed.",
  sources:
    "The texts come from the x402 specification, the x402 packages, the vet402 SDK, and the answers vet402 recorded when it paid sellers.",
} as const;

export function x402ErrorTitle(e: X402Error): string {
  return `${e.text.replace(/: 2 which .*$/, "")}: x402 error`;
}

export function x402ErrorDescription(e: X402Error): string {
  return `${e.short} What happened, how to check on chain whether the money moved, and what to do next.`;
}
