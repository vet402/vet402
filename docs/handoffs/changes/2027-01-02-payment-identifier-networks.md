## 2027-01-02 Payment identifier on Solana, XRPL, Stellar, and Hedera PAYMENT-SIGNATURE

- `src/lib/observatory/payment-signature-shape.ts`: pre-sign reachability probes per chain, Solana memo sha256 fallback, and `attachPaymentIdentifierWhenRequired` as the single post-sign attach path for non-EVM L1.
- `src/lib/observatory/l1-runner.ts`: when x402 v2 declares `extensions.payment-identifier.info.required`, alt-chain purchases run the same pre-sign unbuildable stop as EVM, then attach the identifier from purchase-bound material (memo, signed blob hash, payload hash, or transaction id) before the paid request and payment shape meta.
- `tests/l1-payment-identifier-networks.test.ts`: per-chain header bytes, pre-sign skip, memo hash fallback, and l1-runner source guards.