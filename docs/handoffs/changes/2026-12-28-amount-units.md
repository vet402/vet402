## 2026-12-28 402 の額と台帳の額を、桁をそろえてから比べる（check/batch・check/presign・price_usd）

**何を**
- `POST /api/v1/check/batch` と `check/presign` の照合は `src/lib/api/terms-in-ledger-units.ts` の `matchTermsInLedgerUnits` を通る。402 の額を台帳の 6 桁に直してから（端数は切り上げ）SDK の `matchDeclaredPayTerms` に渡す。BNB の USD1 と JPYC は 18 桁、Stellar の USDC は 7 桁。
- XRPL・Hedera・桁の分からない資産・額 0 は `price_unverified`。理由の語は増やしていない。
- 桁をそろえた後は、同じか安い額が合う。どの網でも同じ。
- Robinhood Chain の USDG、Tempo の OUSD、Injective と Monad の USDC、X Layer の USDT0、Celo の USDT を桁の表（`src/lib/answer-summary/amount.ts`）に足した。契約の decimals と symbol を RPC で読み、公式の一覧に同じアドレスがある物だけ。
- Hedera は比べない。台帳の購入は HBAR だけで、USDC の購入が無い。
- `find` と `find_x402_sellers` の `price_usd` は `src/lib/find/price-usd.ts`。資産と網から桁を引き、ドル建てで桁が分かる資産だけを出す。JPYC・EURC・HBAR・試験網・表に無い資産は null。
- `price-reference/ledger-usd.ts` から BNB と Stellar の割り算を外した。台帳はどの網でも 6 桁。その行はどちらの網の実物の資産でも通らない道だったので、公開の数字は変わらない。

**なぜ**
同じ単位の額どうしだけを比べて「合う」「高い」と言うため。

**影響**
- `check/presign` は、合う accept が無く `price_unverified` だけの時、`next_action` で「この答えだけで払わない」と言う。購入の条件がまだ無い URL（`verified_terms` が null）で受取先だけが分かる時も同じ。 check がもう「払わない」と言う時（最新の支払いが失敗）は、その文のまま。
- 桁の表は after-pay の要約と diagnose の `accept_note` も使う。足した 6 資産は、そこでも記号と額が出る。
- 表に無い 6 桁の USDC（eip155:24101、X Layer の `0x74b7F16337b8972027F6196A17a631aC6dE26d22`）も `price_unverified` になる。どちらの網も vet402 の購入は 0 件。
- `terms_note` の文が 1 文増えた。`accepts[].amount` は送られた額のまま（SDK は額で行を探す）。
- 判定（ALLOW・WARN・BLOCK）・規則・支払いの条件と額は変えていない。DB の読みの数は同じで、`price_asset` の列が増えた。
- SDK の `payOrRefuse` は手元で同じ照合をするので、BNB・JPYC・Stellar の同じか安い額は SDK の次の版まで止まる側のまま。
