# @vet402/mcp-server

## 0.3.7

- `safe_pay` and `pay_if_trusted` return `payment_state` (`paid`, `may_have_paid` or `not_paid`) and `response`, the seller's whole answer. An answer that does not fit in the result, or is not text, is saved to a file only you can read.
- Both tools take `body` and `headers` for the seller.
- A second call for the same request signs nothing while an earlier payment for it is unresolved. `allow_repeat_payment: true` buys again on purpose. Unresolved payments on an EVM chain are kept in `~/.vet402/payments`, so this holds after a restart. Solana payments are remembered only while the server runs.
- A call that is refused, also by the session cap, reads what is known about an earlier payment for the same wallet, method, URL and body before it answers `not_paid`.
- New settings: `VET402_PAYMENT_JOURNAL`, `VET402_PAYMENT_RPC_URL` and `VET402_PAID_CONTENT_DIR`.
