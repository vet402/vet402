# @vet402/mcp-server

## 0.6.0

- New tool `wallet_status`: the Base address, the USDC balance, the spending limits, the amount used in the last 24 hours, what can be spent now, and the payments that are not confirmed yet. It signs nothing and changes no file. When the server cannot pay, it says why and what to do.
- `VET402_WALLET_FILE` names a wallet file to pay with, in place of `VOUCH_PAYER_PRIVATE_KEY`. A file that is missing, a link, open to others, or broken is refused, and so are two settings that name different wallets (`payer_conflict`). Without this variable nothing changes.
- A request that overlaps the same payment on the shared ledger now stops with `previous_payment_settled`, in `safe_pay`, `find_and_pay` and `pay_if_trusted`. `allow_repeat_payment` pays, as before.
- `safe_pay`, `find_and_pay` and `pay_if_trusted` read the USDC balance before the wallet signs. When it is too low, nothing is signed, and the answer names the wallet address, the chain, the balance and the amount needed. After USDC was added, the same call goes through without a wait.
- `viem` is a dependency now, so `-p viem` is not needed to pay. Settings that have it keep working.
- The package comes with `npm-shrinkwrap.json`, so `npx` installs the dependency versions of the release.
- Depends on `@vet402/sdk` ^0.16.0 and `vet402` ^0.2.0.

## 0.5.1

- The package description, the keywords and the start of the README name what the package does in the words people search for.
- A result that an earlier payment stopped says so: `payment_state` and `previous_payment` describe that payment, also on Solana and after a restart. While that payment is unclear or brought no answer, the same request is signed again only when the chain shows that it expired unused, or when `allow_repeat_payment` is true and the payment went through. A purchase that was answered does not hold the next one.
- `@vet402/mcp-server` 0.5.0 also gets `@vet402/sdk` 0.15.1 on a new install. With that pair, a repeat purchase that the spend rules stop returns no approval link. Upgrade to 0.5.1 for the link.
- When an earlier payment stops a call, the summary and the next step depend only on that payment: the seller gave no complete answer, or the answer did not reach the caller (`answer_not_delivered`, with the path of the saved answer when there is one).
- `find_and_pay` returns the status `paid_outcome_unknown` where an earlier payment for the job stops it. The status was `refused`.
- The README section "A payment that stays unclear" lists what the owner of the wallet can do when a payment stays at `may_have_paid`.
- `check_resource_decision` takes `network` and returns `decision_network`. `pay_if_trusted` reads the verdict for the chain of its payee.
- `keyless_daily_limit` and `rate_limited` come with the next step: set `VET402_API_KEY`, or call again after 00:00 UTC. Nothing is signed.
- Browser approval links also work for `price_above_ceiling`, in `pay_if_trusted`, `safe_pay` and `find_and_pay`. For the link, `pay_if_trusted` asks the seller for its price once, without a payment.
- The decision rules in the tool description are the text of rules 2026-12-27.2.
- Depends on `@vet402/sdk` ^0.15.1. Upgrade every server and SDK that uses the same `VET402_SPEND_DIR` together.
- Tool and client copy match the hosted API key-less `/decision` cap (60 a minute per IP).
- README lists every hosted read-only tool, including `check_after_payment`, and drops stale unreleased notes.

## 0.5.0

- `find_and_pay` quote summaries name when the keyless daily limit blocked policy checks, and point to `VET402_API_KEY`.
- `safe_pay`, `pay_if_trusted`, and `find_and_pay` defer acknowledgement until the MCP client finished sending the tool result. The same request does not get a second signature until then. `allow_repeat_payment: true` still signs again on purpose once the earlier payment finished or can no longer settle.
- Depends on `@vet402/sdk` ^0.15.0 for `acknowledgePayment`, `recordAnswerSavedPath`, and `holdUntilAcknowledged`.
- Approval timeout text names when an approval hold ends, using the SDK hold duration.

## 0.4.0

- When owner spend rules block `pay_if_trusted` or `safe_pay`, the server may request a browser approval link from the public vet402 MCP and return `approval` / `approval_error`. Env: `VET402_APPROVAL_LINK`, `VET402_APPROVAL_MCP_URL`.
- Depends on `@vet402/sdk` 0.14.0 for approval holds on the spend ledger.

## 0.3.7

- `safe_pay` and `pay_if_trusted` return `payment_state` (`paid`, `may_have_paid` or `not_paid`) and `response`, the seller's whole answer. An answer that does not fit in the result, or is not text, is saved to a file only you can read.
- Both tools take `body` and `headers` for the seller.
- A second call for the same request signs nothing while an earlier payment for it is unresolved. `allow_repeat_payment: true` buys again on purpose once the earlier payment went through, or can no longer go through. While its authorization can still be used, the call signs nothing. This memory lasts 24 hours. Unresolved payments on an EVM chain are also kept on disk, by default in `~/.vet402/payments`, so this holds after a restart. When that directory cannot be written, the server uses memory only, and the result of a signed payment says so. Solana payments are kept in memory only.
- A refused call without `allow_repeat_payment`, also one stopped by the session cap, no longer answers `not_paid` while an earlier payment for the same request went through without an answer, or may still go through. `payment_state` reports that earlier payment. This covers payments from the last 24 hours. When this server has no wallet for the payee, an earlier payment to the same URL counts.
- New settings: `VET402_PAYMENT_JOURNAL`, `VET402_PAYMENT_RPC_URL` and `VET402_PAID_CONTENT_DIR`.