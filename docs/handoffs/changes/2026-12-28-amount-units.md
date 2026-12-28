## 2026-12-28 402 の額と台帳の額を、桁をそろえてから比べる（check/batch・check/presign・price_usd）

**何を**
- `POST /api/v1/check/batch` と `check/presign` の照合は `src/lib/api/terms-in-ledger-units.ts` の `matchTermsInLedgerUnits` を通る。402 の額を台帳の 6 桁に直してから（端数は切り上げ）SDK の `matchDeclaredPayTerms` に渡す。BNB の USD1 と JPYC は 18 桁、Stellar の USDC は 7 桁。
- XRPL・Hedera・桁の分からない資産・額 0 は `price_unverified`。理由の語は増やしていない。
- 桁を直した額が記録より安い時も `price_unverified`。公開済みの SDK の客が新しく通るのは同額の時だけにするため。6 桁の資産は今までどおり、安ければ合う。
- `find` と `find_x402_sellers` の `price_usd` は `src/lib/find/price-usd.ts`。資産と網から桁を引き、ドル建てで桁が分かる資産だけを出す。JPYC・HBAR・表に無い資産は null。
- `price-reference/ledger-usd.ts` から BNB と Stellar の割り算を外した。台帳はどの網でも 6 桁。その行はどちらの網の実物の資産でも通らない道だったので、公開の数字は変わらない。

**なぜ**
同じ単位の額どうしだけを比べて「合う」「高い」と言うため。

**影響**
- `terms_note` の文が 1 文増えた。`accepts[].amount` は送られた額のまま（SDK は額で行を探す）。
- 判定（ALLOW・WARN・BLOCK）・規則・支払いの条件と額は変えていない。DB の読みの数は同じで、`price_asset` の列が増えた。
- SDK の `payOrRefuse` は手元で同じ照合をするので、BNB・JPYC・Stellar の同額は SDK の次の版まで止まる側のまま。
