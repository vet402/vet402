## 2026-12-31 登記日に運営者表記を1か所で切り替えられるようにする

- **何を**: `OPERATOR_REGISTERED_FACTS` と `src/lib/operator-legal-copy.ts` を足し、`/legal/notice`・`/legal/terms`・Pricing の税・販売者文をそこ経由にした。特商法の表は `CommercialTransactionsDisclosure` に分離し、登記後だけ公開する `/ja/legal/notice` と sitemap 條目（`OPERATOR_IS_REGISTERED` が true のとき）を追加した。`tests/operator-switch.test.ts` で、登記前は今の公開文言の固定値、登記後は注入コンテキストで試験する。
- **なぜ**: 会社登記の当日は `OPERATOR_IS_REGISTERED` と FACTS の1行変更だけで英日の法務表示を揃えたい（オーナー 2026-12-31）。登記前の公開面で変わるのは、英語の `/legal/notice` の4文の主語（we/us → vet402）だけで、金額・返金・支払う相手は変わらない。
- **影響**: 今日は `OPERATOR_IS_REGISTERED` は false のまま。`/ja/legal/notice` は 404、sitemap・内部リンクなし。登記後は `registeredOn`・`taxSentenceEn`・`taxSentenceJa` 必須（試験が落ちる）。`docs/claims.yaml` の特商法引用面を `CommercialTransactionsDisclosure.tsx` に更新した。

## 運営者表記の所在

| ファイル | 文言 | 扱い | 理由 |
| --- | --- | --- | --- |
| src/lib/operator.ts | OPERATOR_FORMER_NAME_EN と登記後の法的名称 | 触らない | 切り替えの定数そのもの |
| src/lib/operator.ts | Prior operator (sole proprietorship) コメント | 触らない | コードの注釈 |
| src/lib/operator-legal-copy.ts | sole proprietorship の false 文と、登記後の移行の1文 | つないだ | 公開面はここの関数だけを呼ぶ |
| src/app/legal/notice/page.tsx | 運営者の導入 | つないだ | operatorHowOperatedIntro |
| src/app/legal/terms/page.tsx | 税の段落 | つないだ | operatorTermsTaxParagraph。Seller 行はこのファイルに無い |
| src/app/legal/terms/page.tsx | operatorTermsTaxParagraph の import | つないだ | operator-notation の既知の例外 |
| src/components/site/PricingPageDetails.tsx | 税の文 | つないだ | operatorPricingTaxSentences |
| src/components/legal/CommercialTransactionsDisclosure.tsx | Seller 行 | つないだ | operatorSellerLineEn / operatorSellerLineJa |
| src/app/security/page.tsx | 法人ではない、という現在形 | つないだ | 登記後だけ会社名と roadmap の文言を切り替え |
| docs/handoffs/changes/2026-12-26-operator-name.md | KIZUNA / sole proprietorship | 触らない | 歴史の事実 |
| docs/handoffs/changes/2026-12-03-eval-d1-operator-notation.md | KIZUNA Creation | 触らない | 歴史の事実 |
| docs/handoffs/CHANGELOG.md | KIZUNA Creation | 触らない | 歴史の事実 |
| docs/drafts/legal-notice-draft-2026-12-03.md | KIZUNA Creation, sole proprietorship | 触らない | 歴史の事実（下書き） |
| tests/operator-switch.test.ts | MAIN_* 凍結文言 | 触らない | 登記前の比較用固定値 |
| tests/operator-notation.test.ts | PINNED 例外 | 触らない | 関門の既知の例外 |