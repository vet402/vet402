## 2026-12-27 売り手が頼んだ測り直しを2件足す
- Tideglass: `GET /v1/batch-audit` 0.01 USDC（Base）。tx を省いた形で、売り手の固定の7件の答えを受け取る。
- Routebench: `POST /v1/tour` 0.03 USDC（Base）。本文は申し込みに書かれた例のまま。
- 変えたのは依頼の一覧（`SELLER_RETEST_REQUESTS`）と、その末尾を数える試験だけ。購入の仕組みは変えていない。1つの id は1回だけ買う。
