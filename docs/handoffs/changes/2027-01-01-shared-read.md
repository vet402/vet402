## 2027-01-01 共有 payTo・価格の掲載では掲載単位の外部決済件数を公開しない

送金は URL を名乗らない。同じ payee_id の active な掲載に、同じ網（base と eip155:8453 は同じ）・同じ額・同じ資産（EVM は小文字）で違う resource_id がある時、索引の endpoint_id 付き件数は「この URL への支払い」と言えない。

- `sharedListingPayeeForEndpoint` は payee_id の等号で兄弟を最大 501 行読み、その範囲だけ一致を見る。一致あり＝共有。読み切って一致なし・価格や受取先が無い＝共有でない。上限まで読んで一致なし・読みの失敗＝分からない。
- 共有と分からない時は、件数を公開の答えに出さない。共有の時だけ、件数のあった所に `SHARED_LISTING_OTHERS_MESSAGE` を出す。
- 判定・理由・並び・wash_dominated に渡す値は変えない。公開へ出す直前に外す。`decide` は共有か分からない時だけ DecisionResult に印を付け、`presentDecision` が落とす。

| 出す所 | 欄 | 扱い |
|---|---|---|
| `GET /observatory/endpoints/:id/facts`（`publicSellerFacts`） | `settlement_30d_*`・`unique_payers_30d_real`・`demand_shape` | 省く |
| `GET /resources/:id/decision`・日次の判定の写し（`presentDecision`） | 同じ | 省く |
| `/check` と MCP `check_x402_seller` | `others_30d`・`summary.record.others_30d` | 数は省く。要約の欄に文 |
| `/find` と MCP `find_x402_sellers` | `others_30d` | 省く。理由は答えに1回だけ付く `OTHERS_NOTE` が言う |
| payee ロールの判定 | なし | 買い手の facts で、掲載の件数を持たない |
| 記録頁・`/sellers`・売り手頁・leaderboard・バッジ・一覧・state・統計・feed・OG 画像 | なし | settlements と settlement_daily を読む所を src で全部数えた。掲載1件の件数を出す所は無い |
| 売り手単位・全体の合計 | 合計 | 変えない。受取先への送金の合計は正しい |

欄の無い表し方は省略。`others_30d` は MCP の出力で元から optional。SellerFacts の5欄は OpenAPI と SDK の型で必須だったので、この変更で任意にした（SDK の型は実行時に残らない）。

修正前から省略できた根拠: `others_30d` は src/lib/mcp/schemas.ts の checkSellerOutput と findSellersOutput で `.optional()`、`summary.record.others_30d` は src/lib/answer-summary/summary.ts で `.optional()`。SellerFacts の5欄は packages/sdk/src/index.ts と docs/openapi.yaml で必須だったので、0 でも null でもなく省略を新しく許した。

| 手で当てた変異 | 落ちた試験 |
|---|---|
| 上限で一致なしを「共有でない」にする | scan: 一致あり・上限・なし／同じ受取先の掲載が多くても…（pg） |
| `presentDecision` の省略を外す | 共有では決済欄を落とす／公開の口（pg） |
| 共有の時の文を外す | 公開の口（pg） |
| 価格・受取先の無い掲載を「分からない」にする | payee_id が無い掲載／価格が無い掲載（pg） |
| 兄弟を読む所だけ active の条件を外す | 落ちない。比べる所（`siblingMatchSql`）にも同じ条件があり、答えは変わらない |

verified: unit, integration, differential
