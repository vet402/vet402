## 2027-01-01 共有 payTo・価格の掲載では掲載単位の外部決済件数を公開しない

送金は URL を名乗らない。同じ payee_id の active な掲載に、同じ網（base と eip155:8453 は同じ）・同じ額・同じ資産（EVM は小文字）で違う resource_id がある時、索引の endpoint_id 付き件数は「この URL への支払い」と言えない。

- `sharedListingPayeeForEndpoint` は payee_id の等号で兄弟を最大 501 行読み、その範囲だけ一致を見る。一致あり＝共有。読み切って一致なし・価格や受取先が無い＝共有でない。上限まで読んで一致なし・読みの失敗＝分からない。
- 共有と分からない時は、件数を公開の答えに出さない。共有の時だけ、件数のあった所に `SHARED_LISTING_OTHERS_MESSAGE` を出す。
- 要約へ文を渡す印は Symbol（`SHARED_LISTING_OTHERS_NOTE`）。`checkSeller` の答えを使うどの口でも、JSON と型の確認に出ない。check の控え（JSON）では `sharedListing` を控えの側に持ち、返す時に印へ戻す。MCP の出口（`ok`）では Symbol の欄を落とす（record の型の確認が Symbol まで見るため）。
- 判定・理由・並び・wash_dominated に渡す値は変えない。公開へ出す直前に外す。`decide` は共有か分からない時だけ DecisionResult に印を付け、`presentDecision` が落とす。

| 出す所 | 欄 | 扱い |
|---|---|---|
| `GET /observatory/endpoints/:id/facts`（`publicSellerFacts`） | `settlement_30d_real` `settlement_30d_raw` `settlement_30d_test` `settlement_30d_measurement` `unique_payers_30d_real` `demand_shape` | 共有（true）と分からない（null）のとき省く。共有でない（false）ときは残す |
| `GET /resources/:id/decision`・日次の判定の写し（`presentDecision`） | 同じ | 印が true または null のとき省く。印が無いときは残し、キー順も変えない |
| `/check` と MCP `check_x402_seller` | `others_30d`・`summary.record.others_30d` | 共有のとき数は省き、要約の同じ欄に `SHARED_LISTING_OTHERS_MESSAGE`。分からないときは数も文も出さない。共有でないときは今の数と文 |
| `/find` と MCP `find_x402_sellers` | `others_30d` | 共有と分からないとき数を出さない。行に説明文は足さない。理由は答えに 1 回付く `OTHERS_NOTE`。共有でないときは今の数 |
| payee ロールの判定 | なし | 買い手の facts で、掲載の件数の欄を持たない |
| 記録頁・`/sellers`・売り手頁・leaderboard・バッジ・一覧・state・統計・feed・OG 画像・SDK の要約 | 出品 1 件の件数 | `src/` と `packages/sdk/src` で `settlement_30d_real`、`othersOf(`、`othersText(` を検索した。ヒットは赤化（`publicSellerFacts`）・`presentDecision`・`othersForPublic`・check・find・facts route・型・試験・OpenAPI だけで、記録頁・`/sellers`・売り手頁・leaderboard・バッジ・一覧・state・統計・feed・OG 画像・SDK の要約は出品 1 件の件数を出していない |
| 売り手単位・全体の合計 | 合計 | 変えない。受取先への送金の合計は正しい |

欄の無い表し方は省略。`others_30d` は MCP の出力で修正前から optional で、この差分は `src/lib/mcp/schemas.ts` を変えていない。SellerFacts の `settlement_30d_real`、`settlement_30d_raw`、`settlement_30d_test`、`settlement_30d_measurement`、`unique_payers_30d_real` は、修正前の `packages/sdk/src/index.ts` 606 行で `settlement_30d_real: number`（`?` 無し、610 行まで同じ形の 5 欄）、修正前の `docs/openapi.yaml` 14403 行の SellerFacts `required` に入っていて、`nullable` ではない。この変更で required から外し、SDK のプロパティに `?` を付けた。SDK は型だけで、この差分に応答 JSON を実行時に捨てる処理は無い。0 は使わない。

| 手で当てた変異 | 落ちた試験 |
|---|---|
| 上限で一致なしを「共有でない」にする | scan: 一致あり・上限・なし／同じ受取先の掲載が多くても…（pg） |
| `presentDecision` の省略を外す | 共有では決済欄を落とす／公開の口（pg） |
| 共有の時の文を外す | 公開の口（pg） |
| 価格・受取先の無い掲載を「分からない」にする | payee_id が無い掲載／価格が無い掲載（pg） |
| `siblingMatchSql` の `status = 'active'` を消す | 落ちない。`siblingScanSql` が active の行しか渡さないので、比べる所の条件は重ねての守り |
| `siblingScanSql` の `status = 'active'` を消す | 終えた兄弟が上限を超えていても…（pg） |

verified: unit, integration, differential
