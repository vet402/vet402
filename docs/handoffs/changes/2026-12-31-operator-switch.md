## 2026-12-31 登記日に運営者表記を1か所で切り替えられるようにする

- **何を**: `OPERATOR_REGISTERED_FACTS` と `src/lib/operator-legal-copy.ts` を足し、`/legal/notice`・`/legal/terms`・Pricing の税・販売者文をそこ経由にした。特商法の表は `CommercialTransactionsDisclosure` に分離し、登記後だけ公開する `/ja/legal/notice` と sitemap 條目（`OPERATOR_IS_REGISTERED` が true のとき）を追加した。`tests/operator-switch.test.ts` で登記前は origin/main 固定値・特商法 HTML ハッシュ、登記後は注入コンテキストで試験する。
- **なぜ**: 会社登記の当日は `OPERATOR_IS_REGISTERED` と FACTS の1行変更だけで英日の法務表示を揃えたい（オーナー 2026-12-31）。登記前の公開面は1文字も変えない。
- **影響**: 今日は `OPERATOR_IS_REGISTERED` は false のまま。`/ja/legal/notice` は 404、sitemap・内部リンクなし。登記後は `registeredOn`・`taxSentence` 必須（試験が落ちる）。`docs/claims.yaml` の特商法引用面を `CommercialTransactionsDisclosure.tsx` に更新した。