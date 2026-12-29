// /blog/x402-paid-but-no-response の本文。署名の確かめは /errors と同じ AUTHORIZATION_CHECK を出す（別の台本を置かない。判定が 2 つになる）。
import { AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import { AFTER_PAY_SAMPLE as S } from "./samples";
import { utcText, type AnswerBlock } from "./types";

const AFTER_PAY_CURL = `curl -sL -X POST https://vet402.com/api/v1/after-pay -H 'content-type: application/json' -d '{"network":"${S.network}","transaction":"${S.transaction}"}'`;

export const PAID_NO_RESPONSE_BLOCKS: readonly AnswerBlock[] = [
  {
    kind: "p",
    text: "Do not sign a second payment yet, because a timeout, a 5xx or another 402 does not show that the first one failed. If you have a transaction hash, `POST https://vet402.com/api/v1/after-pay` tells you with no key whether that transaction moved the money. A `no` there does not clear you to sign again. Sign again only after the chain shows that the signed payment expired unused.",
  },
  { kind: "p", text: "I build vet402. The check without a hash below reads the chain directly and works without it." },
  { kind: "h2", text: "With a transaction hash" },
  {
    kind: "p",
    text: "The hash is in the `PAYMENT-RESPONSE` header, as base64 JSON. Look there even on an error, because `success: false` with a hash can still confirm later.",
  },
  { kind: "code", lang: "bash", label: "Ask after-pay about a transaction", code: AFTER_PAY_CURL },
  {
    kind: "p",
    text: `No key, 20 requests a minute per IP. The hash in that line is one of vet402's own purchases, so on ${utcText(S.checkedAt)} it answered \`${S.do}\`: that payment is not yours. It also read \`money.moved\` \`${S.moved}\` and ${S.amountUsd} USDC on Base.`,
  },
  {
    kind: "p",
    text: 'For your own payment, replace the hash and add `"url"` with the URL you paid. Without `url`, vet402 looks a listing up from the transaction or the recipient, and that may be a different one from the seller you meant. In the answer, read `summary.do` and `summary.money.moved` together:',
  },
  {
    kind: "table",
    label: "What to do for each after-pay answer",
    head: ["`do` and `moved`", "What to do"],
    rows: [
      ["`find_your_hash`, `yes`", "The transaction is one of vet402's own purchases. Find your own transaction hash and send that"],
      ["`do_not_pay_again`, `yes`", "Follow `summary.next`, then ask the seller for the result"],
      ["`do_not_pay_again_yet`, `unknown`", "The transaction is not found or could not be read. Follow `summary.next`"],
      ["`do_not_pay_again_yet`, `no`", "The transaction failed. The signed payment may still be usable, so run the check without a hash"],
    ],
  },
  {
    kind: "p",
    text: "`refund_basis.summary` is text you can send to the seller. A reply without `summary.do` is not a go-ahead. after-pay starts from a transaction, so it cannot see whether your signature has expired. That is why none of its answers tells you to pay again.",
  },
  { kind: "h2", text: "Without a hash" },
  {
    kind: "p",
    text: "This covers x402 v2 `exact` payments with an EIP-3009 authorization, in USDC on Base, Base Sepolia, Arbitrum, Avalanche, Celo or Arc, or in USD1 on BNB Chain. The seller's side can settle your signed authorization until its `validBefore`. The token contract records each nonce it has used, so you can ask it.",
  },
  {
    kind: "p",
    text: "Save the whole block with a text editor as `check.sh`. Put the `PAYMENT-SIGNATURE` value you sent, unchanged, on the line above `END_OF_PAYMENT` in place of the whole sample. Then run `sh check.sh`. It needs python3. The signature stays on your machine, and a public RPC gets the token address, your address and the nonce.",
  },
  { kind: "code", lang: "sh", label: "Authorization check", code: AUTHORIZATION_CHECK },
  {
    kind: "ul",
    items: [
      "The first line shows what was checked. Compare it with the payment you signed, because a nonce you did not sign also reads as unused.",
      "`USED` means the authorization was spent or cancelled. Do not pay again. Find the transfer in your wallet and contact the seller.",
      "`STILL OPEN` means wait and run it again. The script takes the time from the last finalized block, which can be more than 30 minutes old, so this can outlast `validBefore`.",
      "`EXPIRED UNUSED` means a new signature cannot double this one. Some clients sign more than once per request, so get this answer for each payload your wallet signed before you sign a new one.",
      "`UNREADABLE` means this check cannot answer. Do not sign on it. The page for your error text at https://vet402.com/errors says what to do for v1, Permit2 and Circle Gateway.",
    ],
  },
  { kind: "p", text: "Treat a crash or an empty answer as `STILL OPEN`. The same check is on each page of https://vet402.com/errors" },
  { kind: "h2", text: "On Solana" },
  { kind: "p", text: "There is no nonce to read. The payment is a transaction that expires with its blockhash." },
  {
    kind: "ol",
    items: [
      "Wait at least 5 minutes after you signed. A node that has not seen a new blockhash also answers `false`, so an early `false` proves nothing.",
      "Call `isBlockhashValid` at `finalized` for the blockhash you signed with. While it answers `true`, keep waiting.",
      "Then call `getSignaturesForAddress` at `finalized` for your wallet and for your USDC token account, and open the entries since you signed with `getTransaction`. Look for a transfer to the seller's `payTo`. The list alone does not show recipients.",
    ],
  },
  {
    kind: "p",
    text: "Sign again if 5 minutes have passed, the blockhash is no longer valid and no such transfer exists. A transaction built on a durable nonce does not expire this way, so do not use this rule for it.",
  },
  { kind: "h2", text: "If the money moved and nothing came back" },
  {
    kind: "p",
    text: "A new signature is now a new purchase. Send the seller the hash, the URL and the time, and ask for the result or a refund. Refund rules depend on the scheme: https://vet402.com/x402/refunds",
  },
  { kind: "p", text: "If the answer was 202 Accepted, look for a job URL in the body and poll that first." },
  { kind: "p", text: `Commands and answers checked on ${utcText(S.checkedAt)}.` },
];
