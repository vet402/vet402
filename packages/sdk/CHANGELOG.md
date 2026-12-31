# @vet402/sdk

## Unreleased

- With `allowRepeatPayment: true` and `callStart`, a payment of another call that was still running when this one started, and settles meanwhile, holds the request (`previous_payment_settled`). A settled payment whose call was over by then does not. An earlier payment that can still settle stops the call as before (`previous_payment_pending`), also with `repeatOfRowId`. Pass `repeatOfRowId` with the ledger row id of the purchase you repeat to pay again in that case. A value that is not a non-empty string throws `invalid_repeat_of_row_id`. `payOrRefuse`, `pay`, `payChecked` and `safePay` take the option.
- The same request on Base and on Celo counts as one purchase: an open payment on one chain holds the request on the other. The SDK does not pay on Celo yet, and `network: "celo"` is refused with `invalid_network`.
- New option `rpcUrls` on `payOrRefuse`, `pay`, `safePay`, `findAndPay`, `buyFindAndBuy` and `findEarlierPayment`: a JSON-RPC URL per chain, to read an earlier payment on the chain it was made on. Default: the public RPC of that chain. `payOrRefuse`, `pay`, `safePay` and `findAndPay` throw `invalid_rpc_urls` for a value that is not an http(s) URL.
- A `SafePayJournal` of your own can add the optional `durable()`, which says whether its records outlive the process.
- Of the calls that start the same request without an `idempotencyKey` at the same moment and share a payment journal, one asks the wallet. The others stop with `previous_payment_pending` or `previous_payment_settled`. This holds for `createFilePaymentJournal` and for a journal of your own that has the two new optional functions `create` and `swap`. To buy the same thing several times at once, give each purchase its own `idempotencyKey`.
- `createFilePaymentJournal` takes a short lock next to the record (`<hash>.json.lock`) while it writes. The lock of a process that ended is taken over. The folder has to be on a file system with hard links, as for `createFileSpendLedger`.
- A `SafePayJournal` gets new keys that start with `done:`, one per request, when a payment without an `idempotencyKey` was answered. A journal without `create` and `swap` gets them only for a payment without a row on a spend ledger. `createFilePaymentJournal` keeps them in files named `done-<hash>.json`, leaves them out of `list()` and removes those older than a day. In a journal of your own, remove them after a day. See "What a journal of your own has to know" in the README.
- `findEarlierPayment` also looks for the same request on Celo.
- New exports: `siblingRequestKeys` and the types `PaymentRequest`, `PaymentRpcUrls` and `SiblingRequest`.

## 0.16.0

- New entry `@vet402/sdk/wallet` to read a wallet file on this computer. `readWalletKeyFile` refuses a file that is missing, a link, open to others, or broken. `readWalletStatus` returns the USDC balance on Base, the spending limits, the amount used in the last 24 hours, what can be spent now, and the payments that are not confirmed yet. It signs nothing, takes no lock and changes no file. A value that could not be read is `null`, never 0. `formatWalletStatus` writes the same figures as text.
- A request that overlaps the same payment on the shared ledger now stops with `previous_payment_settled`. `allowRepeatPayment: true` pays, as before.
- New for that rule: `spendLedgerCallStart(ledger)` and the option `callStart`, for a caller that does other work before it calls a paying function. A `SpendLedger` of your own can add the optional `listFinishedPayments()`. Without it the times of the two calls are compared.
- New option `checkBalance` on `payOrRefuse`, `pay`, `safePay`, `findAndPay` and `buyFindAndBuy`: a wallet that holds less USDC than the payment needs is not asked to sign, and the same call goes through right after USDC was added. The reason code is `payer_insufficient_balance`, a new value of `PAY_REFUSE_REASONS`, and `balance_shortfall` has the figures. Default off.
- `safePay` with `allowRepeatPayment` that is refused before it signs leaves the earlier payment remembered.

## 0.15.1

- The package description, the keywords and the start of the README name what the package does in the words people search for.
- One rule for a request whose earlier payment is unclear or brought no answer, in every paying function: without `allowRepeatPayment`, the same request with the same `idempotencyKey` is signed again only when the chain shows that the earlier payment expired unused. A purchase that was answered does not hold the next one, so the same call buys again. An earlier payment that holds the request is reported in `paymentState` and `previousPayment`, also when the call stops before its payment step. See "What happened to the money" in the README.
- A call that stops for an earlier payment has the reason code `answer_not_delivered` next to `previous_payment_settled` when the seller answered and the answer did not reach the caller. Without it the seller gave no complete answer. `previousPayment` from the spend ledger has `answerSavedPath` when the answer was saved.
- `findAndPay` and `buyFindAndBuy` return the status `paid_outcome_unknown` where an earlier payment for the job stops the call. The status was `refused`. Read `paymentState` and `previousPayment` for the money.
- An earlier Solana payment on the spend ledger is now looked up on the chain at `svm.rpcUrl`, for at most 20 seconds and 10 pages of the wallet's history. Use an RPC with full history.
- Upgrade every process that shares one spend ledger folder together, `@vet402/mcp-server` included. The reader leaves out fields that it does not know. A `SpendLedger` of your own can add the optional `listOpenPayments()`.
- `keyless_daily_limit` and `rate_limited` are named next to `evidence_unavailable` by `payOrRefuse`, `pay`, `safePay`, `findAndPay` and `buyFindAndBuy`. `payChecked` returns the word in `vet402Limit`. Nothing is signed for that URL.
- `payChecked` takes `apiKey`, applies `rules.maxPerTxUsd` to the price the seller asks for, and names the reason of a refusal in `refusedBy`.
- `checkVet402Resource` and `vet402BeforePay` take `network` (CAIP-2, or a name such as `base` or `solana`), and `Vet402ResourceCheckResult` has `network`.
- Adds `vet402BeforeSign(client, http)` for `@x402/fetch` and `@x402/axios` 2.23.0 or later: one line that, together with a fetch that does not follow redirects (`redirect: "error"`, axios `maxRedirects: 0`), asks vet402 about the URL you called before the wallet signs.
- `vet402BeforePaymentHook` and `vet402OnPaymentRequested` follow `onUnknown` when the 402 has no URL that vet402 can look up: no URL, a URL that is not https, an MCP tool name, a local host or vet402's own API. With the default `"allow"` the payment goes ahead, as before. With `"refuse"` it stops from this version on. If you pay for MCP tools that name no https URL, use `"allow"`. The README says which URL each hook looks up.
- A 402 with many payment options or a large body is checked by its payment terms. When those are too large to check, or vet402 answers for the URL and cannot read them, nothing is signed. `onLookupError` decides when vet402 does not answer.
- On a chain that vet402 does not read, a BLOCK of the same URL on another chain stops the signature, unless its only BLOCK reason is `l0_fail`, which is about the listing of one chain.
- `pay` and `createVet402Fetch`: after the caller's `signal` aborts, the wallet is not asked, and a call that sent no payment ends without waiting for a chain read.
- New exports: `vet402BeforeSign` (types `Vet402SigningClient` and `Vet402HttpClient`), `spendLedgerRequestKey`, `findBuyJobKeySha256`, `isLocalHost` and the type `Vet402LimitCode`.
- Types: `refusedBy` of `payChecked` and `FindAndPaySignatureOutcome` have more values, so an exhaustive `switch` over them needs the new cases. `PAY_REFUSE_REASONS` has the new value `answer_not_delivered`, and `safePay` can return `journal_authorization_used:answer_not_delivered` with `already_paid`. New optional fields: `unreadableReason` and `reasonCodes` on `EarlierPaymentReport`, `spendLedger`, `svmRpcUrl` and `jobKeys` on `EarlierPaymentQuery`, `onWalletAsked` on `PayOrRefuseInput`.
- Seller lint maps Solana v1 network slugs to the same genesis ids as payments.
- `payChecked` journals the vet402 recommendation (WARN, BLOCK, or unknown) before signing.
- `pay()` reads the same 402 accept as `payOrRefuse` and refuses when the picked price is above the first protocol-eligible offer.
- The per-payment cap is rounded down to a whole micro USDC and compared as an integer, so an amount over the cap is `price_above_ceiling`.
- Public copy says key-less `/decision` is limited to 60 reads a minute per IP.
- README states when a lowered seller price can be signed and documents cross-process double pay with `idempotencyKey`.

## 0.15.0

- `checkVet402Resource` accepts optional `apiKey` and sends it on `/resolve` and `/resources/{id}/decision` only. `quoteFindAndBuy` passes `apiKey` through to that check and surfaces `keyless_daily_limit` and `rate_limited` as quote statuses instead of `evidence_unavailable`.
- `acknowledgePayment` and `recordAnswerSavedPath` clear `answerPending` after the caller received the answer. `pay`, `payOrRefuse`, `safePay`, and `findAndPay` take optional `holdUntilAcknowledged`. When true, a settled payment stays held until acknowledgement. Default is off, so existing callers behave as before.
- `createFilePaymentJournal` and `createFileSpendLedger` persist `answerPending` and clear it through the acknowledgement APIs.
- USD ceilings compare amounts in micro units so string and number inputs match the same limit.
- `safePay` and `vet402BeforePay` cap how many bytes of a seller response are read for declared output shape checks.
- On one chain with one currency, quoted prices compare in that currency even when the asset is not USDC.
- Seller lint treats a declaration with only `type` and `example` as missing output shape, not as a full body declaration.
- `vet402BeforePaymentHook` and `vet402OnPaymentRequested` follow `onUnknown` for chains vet402 does not read instead of always blocking.
- `vet402BeforePaymentHook` and `vet402OnPaymentRequested` accept optional `apiKey` and send `Authorization: Bearer …` on `POST /api/v1/check/presign` only. When `selectedRequirements.network` is set, `vet402BeforePaymentHook` adds `?network=<network>` to that URL, so the verdict is for the chain the client will sign on.
- The payment hook now checks the option the client chose. Before, it checked the first option with the same payTo, so a seller with one address on many networks could be stopped or passed on the wrong option.
- `safePay` reads the declared media type and output shape from the option that was paid when several options share one payTo. When that still leaves options with different declarations, it uses none of them. `readDeclaredOutput` takes an optional third argument, the network.

## 0.14.0

- Shared spend ledger: `approval_hold` rows, `beginApprovalHold` / `finalizeApprovalHold` on `SpendLedger`, and reason code `approval_pending`.
- `payOrRefuse` may return `approval_hold_facts` when spend rules refuse after the 402 is pinned. `pay` and `safePay` pass through `x402_accept` for the pinned accept.

## 0.13.0

- `payOrRefuse` returns the seller's answer in `response`. It takes `method`, `headers` and `body`, and sends the same request for the 402 and for the payment. Before, the answer was dropped and a POST always carried `{}`. `payChecked` gains the same fields.
- Every paying function returns `paymentState`: `"paid"`, `"may_have_paid"` or `"not_paid"`. When the seller's receipt is missing, the SDK reads USDC `authorizationState` before it answers. New options `rpcUrl` (default: the chain's public RPC, `null` reads nothing) and `chainCheckMs` (default 4000).
- `SafePayJournalRecord.state` may be `"unsigned"` when the record was written without a signed payment. A call that stops before it signs still reports any earlier payment for the same request instead of `"not_paid"` when the journal or memory holds one.
- `SafePayJournal` may implement `list()` so tools can look up earlier payments by URL when the payer is unknown. `findEarlierPayment()` is exported for adapters that refuse before `pay()`.
- `findAndPay` remembers signed work per job key (URL and request shape, not wallet) so a wallet change in the same process does not hide an earlier unresolved payment for that job.
- The same request is not signed again until the earlier payment is resolved. New reasons `previous_payment_pending` and `previous_payment_settled`, new field `previousPayment`, new options `idempotencyKey`, `paymentJournal` and `allowRepeatPayment` on `pay` and `payOrRefuse`. This holds inside one process. A call that is refused for another reason still reports the earlier payment. `paymentJournal` carries it to other processes, and `createFilePaymentJournal(dir)` is one that keeps files. `safePay` does the same with no `idempotencyKey`, and returns `authorization_pending` or `already_paid`.
- A paid answer is read to its end before the call returns, up to `maxResponseBytes` (default 100 MiB) and `responseBodyTimeoutMs` (default 120 seconds). A broken answer is `failed` with `answer_incomplete` and `answer_cut`, `answer_too_large` or `answer_late`, and `response` holds the part that came. An empty answer is `paid` with `answer_empty`. The same request is then not paid again without `allowRepeatPayment: true` or another `idempotencyKey`. Before, a cut, endless or oversized body was handed over as a finished purchase.
- Nothing is thrown after the wallet signed. A status outside 200 to 599, a body that cannot be decoded and any other error come back as a result with `paymentState`, and the amount counts.
- Two calls for the same request at the same moment no longer both pay. The second stops with `previous_payment_pending`. Give each purchase its own `idempotencyKey` to buy the same thing several times at once.
- Two processes that start the same unnamed request at the same moment can still both sign. Use one worker per job or a named `idempotencyKey` when that matters.
- An unnamed request without a delivered answer is held for 24 hours and until its authorization expires. After both, the same call is a new purchase and the chain is not read.
- Solana payments are not written to `paymentJournal` today. After a restart the journal can stop another signature only for an EVM payment: one with the same `idempotencyKey`, or without a key, one with the same wallet, chain, method, URL and body.
- A wallet that declines to sign leaves the request free. A journal that cannot be read stops with the new reason `journal_unreadable`.
- Solana: an earlier payment counts as not paid only when the chain has passed the transaction's last valid block and holds no successful transaction with the same message.
- `safePay`: `rpcUrl` now defaults to the chain's public RPC. Pass `null` for the old behaviour, where an earlier record is never cleared.
- A payment that settled and was answered with a 2xx but no receipt is now `status: "paid"` with the reason `settlement_confirmed_on_chain`. A payment that settled and was not answered has the reason `paid_without_answer`.
- The payment stays valid for the seller's `maxTimeoutSeconds`, from 60 to 600 seconds. It was cut to 120, so sellers that need 300 refused it.
- `validAfter` is `0` for x402 v2 and ten minutes back for v1, the values the official clients use. A buyer clock more than a minute ahead no longer makes the payment too early. `receipt.clockSkewSeconds` and the reason `buyer_clock_skew` name a clock that is off.
- An x402 v1 seller that puts its terms in the 402 body can be paid.
- `accepted` in the payment carries every field the seller sent. Before, extra fields were dropped and a strict seller found no match.
- `receipt.sellerError` holds the seller's reason for refusing a payment. The reasons `payer_insufficient_balance`, `authorization_not_valid_yet`, `authorization_expired` and `authorization_window_rejected` name the common ones.
- `findAndPay` stops when a row already has an unresolved payment, instead of moving to the next seller.
- `Vet402RefusedError`, `Vet402PayFailedError` and `SafePayError` say in the message what happened to the money.

## 0.12.0

- **Breaking (Solana):** `peerDependencies["@solana/web3.js"]` is now `^3.2.1`. Pin web3.js v1 callers must stay on `@vet402/sdk@0.11.0` or upgrade web3.js and make `Keypair.fromSecretKey` / `VersionedTransaction.sign` async at call sites.
- `spl-token-lite` parity tests use an isolated web3.js v1 + `@solana/spl-token` oracle under `tests/fixtures/solana-web3-v1-oracle` (the library does not accept v3 `PublicKey` instances).
- JSDoc for `svmAccountFromKeypair` now shows `await Keypair.fromSecretKey` (web3.js v3).

## 0.11.0

- Adds `findAndPay`. It reads the free `GET /api/v1/find` list for a job string or a source URL, then calls `safePay` on each row. A row vet402 stops is not paid. The next row is tried only when this row was not signed. Once this call has signed, it stops and returns the nonce, the transaction and the response facts, including when the answer arrived, when it did not, and when a 402 or `success: false` names no transaction. The payment request is aborted when that wait is interrupted. The same URL and request are not signed twice, in one call or across calls (`signatureStore`, default in-memory). A later call that finds an unresolved signature returns that evidence and does not sign another row.
- Adds `vet402BeforePaymentHook` for `x402Client.onBeforePaymentCreation` and `vet402OnPaymentRequested` for an MCP client. Both post the 402 to `/api/v1/check/presign`. The x402 hook checks the accept the client has selected. The MCP hook cannot see that choice, so it allows terms only when every accept has `terms_match: true`. A mix is false. Unknown and unreadable follow `onUnknown` and `onLookupError`, as `vet402BeforePay` does. `@x402/core` is an optional peer and is not imported.
