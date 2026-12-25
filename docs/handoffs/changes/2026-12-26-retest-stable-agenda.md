## 2026-12-26 売り手が頼んだ買い直しを3件足す
- StableDomains（stabledomains.net）: `/api/v1/drops/full` 0.01 USDC と `/api/v1/valuation` 0.02 USDC。売り手のメール（2026-12-25 UTC）の URL のまま。
- Agenda Output Verification: 3回目の1回、0.01 USDC。前の2回は HTTP 503 で届かず、USDC は動いていない。売り手の口への決済が Base で1件成立した後に頼まれた。
- 変えたのは依頼の一覧（`SELLER_RETEST_REQUESTS`）と、その末尾を数える試験だけ。購入の仕組みは変えていない。1つの id は1回だけ買う。
