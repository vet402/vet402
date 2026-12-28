## 2026-12-29 売り手が頼んだ測り直しを2件足す
- Tensorust: `GET /v1/rate-move` 0.05 USDC（Base）。売り手から直したとの連絡があり、同じ URL をもう1回だけ買う。
- ReceiptScope: `GET /v1/transfers` 0.01 USDC（Base）。申し込みに書かれた例の URL のまま。
- 変えたのは依頼の一覧（`SELLER_RETEST_REQUESTS`）と、その末尾を数える試験だけ。購入の仕組みは変えていない。1つの id は1回だけ買う。
