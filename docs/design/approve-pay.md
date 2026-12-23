# Payment approval (human in the loop)

## Purpose

MCP agents can call `request_payment_approval` so a human reviews vet402's ALLOW verdict and live 402 terms, then signs one EIP-3009 authorization in a browser wallet. The agent polls `get_payment_approval` and attaches the returned header when calling the seller. vet402 never holds payer keys, never submits the seller request, and never moves funds.

## Data flow

1. Agent → MCP `request_payment_approval` (url, optional network, optional max_amount_usd ≤ 5). Response includes `approval_id`, `approval_url` (human only), and a one-time `retrieval_token` (agent only, not in the URL).
2. Server → `check_x402_seller`, then `diagnoseLive` (unpaid 402 read).
3. Server creates `payment_approval_requests` row only if recommendation is ALLOW and live Base USDC terms match `verified_terms` via `matchDeclaredPayTerms`.
4. Human opens `https://vet402.com/approve/<id>` (no retrieval token in the URL). Server issues a per-page-load action token (stored as sha256). Human connects EIP-1193 wallet and signs `TransferWithAuthorization` using the server-chosen EIP-3009 nonce for that row.
5. Server verifies signature (amount, payTo, asset, time window), writes it in the form USDC accepts (`v` 27/28, low `s`, checksummed addresses), stores encoded payment header once.
6. Agent → `get_payment_approval` with `id` and `retrieval_token` → attaches header (once) → calls seller.
7. Agent may use `check_payment_proof` / `check_after_payment` per `after_pay` hints.

## The approve page and a real wallet

Since 2026-12-23 (`src/app/approve/[id]/ApproveWallet.tsx`, sentences in `src/lib/approve/page-text.ts`):

1. The page finds every wallet in the browser with EIP-6963 (`watchBrowserWallets`, `src/lib/wallet/use-browser-wallets.ts`). With two or more, it asks none of them anything and lists them by name. The name comes from the extension, so it is shown as one line of plain text of at most 32 characters, and the icon is never used. A `window.ethereum` that did not announce itself stays in the list. Every later request and event goes to the picked wallet only, and "Use another wallet" returns to the list.
2. Connect. With one wallet there is no step at all when it already shares an account with vet402.com. The page asks `/api/approve/<id>/wallet-check` at once. A wallet with an EIP-7702 delegation outside the list below, a contract wallet, an unreadable account or an account short of USDC keeps Approve disabled, with the reason and the next step next to it.
3. One press of **Approve payment** moves the wallet to Base (`ethEnsureChain`), runs `wallet-check` again, reads the chain again, then asks for the signature. MetaMask keeps one network per site. It switches with no window when the site already has permission for Base, and with one window when it does not. A declined switch asks for no signature and changes the button to "Switch to Base and approve".
4. `accountsChanged` and `chainChanged` update the page and run the check again. "Use another account" opens the wallet's picker (`wallet_requestPermissions`).
5. The remaining time counts down from the server's clock. At zero the buttons go away. The page shows the status itself, so it changes with the answer. A page opened after the decision says what to do next.

Time in the signature comes from `server_time` in the `wallet-check` answer, never from the device: `validAfter` = server time - 600 seconds (the same value as the x402 v1 client in `@x402/evm`), `validBefore` = server time + 600 seconds. The server accepts `validAfter` up to 1,200 seconds old, so the wallet window may stay open for 8 minutes (at least 120 seconds must be left when the signature arrives). After that the answer is `authorization_expired` and the person can press Approve again (same nonce, so at most one signature can ever settle).

The stored `accepted` is the accept of a v2 402 exactly as the seller wrote it, up to 4,096 bytes. A larger one is refused before a request is opened (`accept_not_returnable`). The signed values never come from that copy. They come from the checked fields. A standard v2 seller (`@x402/core`) compares `accepted` with its own terms field by field and answers "No matching payment requirements" when one is missing. A 402 that says `x402Version: 1` gets an `X-PAYMENT` header.

Checks: `tests/approve-wallet-page.test.ts` and `tests/approve-real-wallet.pg.test.ts` press the real page with a wallet that follows MetaMask's rules (`tests/helpers/metamask-wallet.ts`). `npx tsx scripts/check-approval-on-base.ts` simulates the signature on the real Base USDC contract with `eth_call` and sends nothing. `tests/wallet-pages-guard.test.ts` fails when a new page asks for a signature without the chain switch or `EIP712Domain`, or reads `window.ethereum` alone.

## Accounts with an EIP-7702 delegation

Since 2026-12-23. USDC on Base asks the code at the payer's address (`isValidSignature`, ERC-1271) when there is any, so an owner's signature is worth something only when the delegate accepts it.

- The page takes one delegate: `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B`, MetaMask's `EIP7702StatelessDeleGator` 1.3.0. The list, its sources and the read date are in `src/lib/approve/known-delegates.ts`. MetaMask's deployment list names a 7702 delegate for 1.3.0 only. Its code accepts the owner key's signature, keeps no state of its own for that, and is no proxy.
- Any other delegate, a contract wallet and unreadable code are stopped before the wallet window, and again when the signature arrives.
- The server's own check is unchanged: the ECDSA signature must come from the payer's key.
- For a delegated account only, the server then asks Base USDC with an `eth_call` of `transferWithAuthorization` (`src/lib/approve/usdc-accepts.ts`), and reads the account's code once more after the answer. No header is made unless both pass. The request stays pending, so the person can try again.

| Answer | `code` | Status |
|--------|--------|--------|
| short of balance (USDC checks the signature first) | `insufficient_usdc` | 422 |
| any other revert | `signature_refused_by_usdc` | 422 |
| timeout, RPC error, unexpected answer | `signature_check_unavailable` | 503 |

What stays open: a delegation changed after the header was made, and a seller with its own rule. The verifiers in the x402 repository (TypeScript, Go and Python, read 2026-12-23) ask `isValidSignature` for a payer with code, so they accept this delegate. A seller or facilitator with a rule such as "the payer has no code" refuses it. How hosted facilitators behave was not measured. The page and the MCP text say that a seller can refuse.

## Next step in each answer

Since 2026-12-23 both tools return `next_step` (text) and `next_action` (the `NextActionV1` keys plus `mcp_args_needed` and `retry_after_seconds`). `get_payment_approval` also returns `record_url`. Code: `src/lib/approve/next-action.ts`.

| State | `reason_code` | Next |
|--------|--------|--------|
| Request opened | `open_approval_url` | person opens `approval_url`, then `get_payment_approval` |
| pending | `approval_pending` | wait, same tool |
| approved, token missing or wrong | `retrieval_token_required` | same tool with the token |
| approved, header held, under 60 seconds left | `authorization_ran_out_unreturned` | new approval allowed. The header was never returned and no later call can get it |
| approved, header returned | `pay_seller_once` | call the seller once, then `check_after_payment` |
| approved, header gone, nonce used | `authorization_used` | `check_after_payment`, no new payment |
| approved, header gone, nonce unused, window passed | `authorization_unused_expired` | new approval allowed |
| approved, header gone, nonce unused, window open | `authorization_unused_live` | wait |
| approved, header gone, chain unreadable | `authorization_unreadable` | wait, no new payment |
| Row lacks payer, nonce or approval time | `authorization_record_incomplete` | stop, no new payment |
| expired or rejected, row shows no signature | `approval_expired_unsigned`, `approval_rejected_unsigned` | new approval allowed |

`validBefore` is not a column. The window counts as passed when the Base block time is at least `approved_at` + 660 seconds (the latest `validBefore` the signature check accepts) + 60 seconds. The row does not record whether the header was handed out or cleared by the 10 minute limit, so both cases go through the chain read.

## Limits

| Control | Value |
|--------|--------|
| Request TTL | 15 minutes |
| Per-request amount cap | 5 USDC (6-decimal atomic), not raised by env |
| Agent `max_amount_usd` | Optional lower cap only |
| User `approval_max_usd` | Optional lower cap in the MCP server URL (`https://vet402.com/mcp?approval_max_usd=1`). A value that cannot be read refuses the request |
| Signed header retention | Returned once on `get_payment_approval`, then cleared. Not returned with under 60 seconds left; unclaimed headers expire after 10 minutes |
| Chain | Base mainnet USDC EIP-3009 only |
| Rate limits | MCP `approve-request` 10/min/IP; MCP `approve-get` 30/min/IP; sign, reject and wallet-check share 30/min/IP |

## Threats and mitigations

| Threat | Mitigation |
|--------|------------|
| Agent supplies malicious payTo/amount | Terms taken only from live 402 after check; agent fields ignored |
| payTo swap after human reviews page | Signature must match stored payTo, amount, asset; server recovers signer |
| Replay of approval | Row moves pending → approved once; second sign gets `already_approved` |
| Stolen approval id | Id is unguessable; `payment_header` needs `retrieval_token` from the creating agent; sign/reject need page action token and allowed Origin; header TTL short; no PII in row |
| Signature replay on another request id | Each row stores one EIP-3009 nonce; sign rejects nonce mismatch |
| vet402 hot wallet | No server-side signing; browser wallet only |
| Log leakage | Routes use `logServerErrorSafe`; signatures not logged |
| Delegated account whose code refuses the owner's signature | One listed delegate, then an `eth_call` to Base USDC and a second code read before the header is made |
| Oversized authorization window | `validBefore` bounded above and below server time. `validAfter` at most 1,200 seconds old |
| WARN/BLOCK seller | Request refused; no row |
| DB unavailable | MCP 503; page 404 |

## Out of scope

- Facilitating settlement or refund
- Non-Base rails on the approve page
- Raising the 5 USDC cap without product and security review

## Deployment

Apply `scripts/sql/2026-12-18-payment-approval.sql` on production before enabling writes. Schema mirror: `paymentApprovalRequests` in `src/lib/db/schema.ts`.