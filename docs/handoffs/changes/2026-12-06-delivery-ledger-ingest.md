## 2026-12-06 公開データの台帳（vet402-solana data/records）を判定に入れる

## なぜ

台帳 `~/vet402-solana/data/records/<日付>/obs_*.json`（署名つき x402-observation 9,981 件・153 URL）に vet402 が払った記録があるのに、本番の目録（`x402_endpoints`）に無い URL は `/api/v1/check` と MCP `check_x402_seller` が `not_in_catalog` を返していた。例: `https://api.xona-agent.com/token/pumpfun-trending`（GET・Solana・9/28〜12/04 に 119 回払って全部 HTTP 500）が BLOCK にならない。

## 変えたもの

- `src/lib/observatory/delivery-ledger-source.ts` — 新しい source `vet402_delivery_ledger` と、行の印（`delivery_ledger_public_record`）。
- `src/lib/observatory/delivery-ledger-ingest.ts` — 記録を読む（読めない・形の違う記録は数えて止めない）→ (canonical URL, method) でまとめる → **他の source に同じ canonical URL と method の出品が 1 つも無い URL だけ** `x402_endpoints`（source = `vet402_delivery_ledger`）と `x402_l1_purchases` へ写す。冪等は (network, lower(tx_hash))。
- `scripts/ingest-delivery-ledger.ts` — 既定 dry-run（書かない・DB は読むだけ）、`--apply` で書く、`--url <URL>` で 1 URL、`--records <dir>`（既定 `~/vet402-solana/data/records`）。
- `src/lib/observatory/seller-retest-requests.ts` — `notSellerRetestRequestSourceSql()` に新 source（目録一覧・L0/L1 の候補・公開の掲載数から外れる）。
- `src/lib/observatory/l1-public-aggregate.ts` — `notDeliveryLedgerPurchaseSql(alias)`（公開の L1 総数からこの source の購入を外す述語）。
- `src/lib/observatory/settlement-source.ts` — `lateSettlement.matchedBy = delivery_ledger_public_record` も `vet402_lane_record`（売り手のレシート `seller_claim` に見せない）。
- coverage7d と measurementAge の定義文に `vet402_delivery_ledger` を足した（state route・measurement-age.ts）。

### 1 記録 → 1 行

| 列 | 値 |
|---|---|
| status | `settled`（台帳は決済した支払いにしか記録を作らない。`paymentSettled` が true でなければ写さない） |
| http_status_paid | `verdict.checks.httpStatus`（無ければ `response.status`） |
| payload_non_empty | `verdict.checks.bodyNonEmpty`（記録なしは NULL のまま） |
| tx_hash / payer / pay_to / asset / amount_units / spent_units | `payment` の値（EVM の 16 進だけ小文字） |
| attempted_at | `request.ts` → 無ければ `response.receivedAt` → 無ければ `issuedAt` |
| settlement_verified | true・理由 `delivery_ledger_public_record` |
| l2_schema | `no_declaration` |
| raw_response_meta | `deliveryLedgerIngest`・`ledgerRecordId`（obs_…）・`ledgerVerdictCode`・`ledgerSource`（dataset・row）・`ledgerAnchorTx`・`lateSettlement`・下の入力の記録 |

帰属（`fix-modes.ts` の (d) 入力）: 記録の `resourceUrl` はクエリを落とした形なので、記録だけでは送った要求の URL が分からない。記録の `source`（dataset・row）が指す公開データの行（`data/remeasure/*.json`・`data/solana/census-*.json`・`data/base/purchases.jsonl`）の `requestUrl` が、クエリの無い `resourceUrl` と同じときだけ `requestQuery: "empty"`、GET なら `requestBody: "none"` を書く（L1 ランナーが宣言の無い出品に書く値）。それ以外は書かない（`input_unrecorded`・売り手の側に数えない）。xona の 119 件は全部この証拠がある。

### 判定への効き方（規則は変えていない）

写した出品は L0 プローブが無い（`l0_unverified`・WARN）。BLOCK は L1 の「売り手の側（確定）の払ったのに届かない」が最後の配達より後に 2 回以上（rules.ts）。xona は 30 日窓に 48 件の 500（別の UTC 日）で BLOCK。

## 公開の L1 総数から外した所（売り手ごとの面には入れたまま）

| ファイル | 面 |
|---|---|
| `src/lib/observatory/reader.ts` getObservatoryStats | state の `l1`（attempts・settled・delivered・settledNotDelivered・inconclusive・endpoints*・settledLateLinked ほか）・`l1.byChain`・`l1.byFacilitator`・`l1.lastAttemptAt`・`settledTimeWindow*`。ホーム・/observatory/state・/reliability・/x402/statistics・/x402/refunds・markdown 面は同じ関数を読む |
| `src/lib/observatory/l1-public-aggregate.ts` reliabilitySql | /reliability の L1 集計 |
| `src/lib/reliability/report.ts` | /reliability の返金の母集団 |
| `src/lib/observatory/purchase-stage.ts` | state の lifecycle |
| `src/lib/observatory/answer-check/state-aggregate.ts` | state の `l1.answerCheck` |
| `src/lib/observatory/measurement-age.ts` | state の measurementAge の L1 |
| `src/lib/observatory/metrics-rollup.ts` | `x402_daily_metrics`（日次の図）と drift 検査 |
| `src/lib/observatory/delivery-by-protocol.ts` | 方式別の配達率 |
| `src/lib/observatory/concentration.ts` | 集中度（出品側も外した） |
| `src/lib/observatory/decisions.ts` | 公開判定フィードと合計・/impact の受領証 |
| `src/lib/observatory/home-example.ts` | ホームの 1 件と窓の件数 |
| `src/lib/observatory/traceable-by-chain.ts` | 鎖ごとの辿れる 1 件 |
| `src/lib/observatory/ledger-export.ts` | export.csv と月次凍結 |
| `src/lib/observatory/delivery-export.ts` / `delivery-feed.ts` | delivery.csv・delivery-feed |
| `src/lib/wallets/public-wallets.ts` | /wallets の件数 |
| `src/app/api/v1/observatory/live/route.ts` | ライブフィード |
| `src/lib/settlements/ingest-l1.ts` | settlements への写し（公開の決済件数） |
| `src/lib/settlements/context.ts` | wash 分類の測定ウォレット（台帳の payer を足さない＝今の分類のまま） |

出品の数（state の totalEndpoints・coverage・概要一覧）は `notSellerRetestRequestSourceSql()` で外れる（evm/keeta と同じ）。

入れたまま（売り手ごとの面）: decide の facts（seller-facts・l1-window-purchases）、/check と MCP、記録頁と purchases API（reader.ts getEndpointDetail / getEndpointPurchases・mcp/reads）、/sellers 系（sellers/reader・board。Base の出品だけ）、sellers.json フィード、find、kys、graph、history-flags、erc8004 系、refund-reader、evidence-pack、receipts。evm/keeta の写しと同じ扱い。

## 本番で流す手順（psql だけ・執行部が流す）

この環境では本番の DATABASE_URL を node / npx / tsx に渡せない（2026-11-10 の事故の後のフック）。本番へは psql にシェル変数で渡すだけにする。`PROD_DB` はシェル変数（ファイルに書かない）。

1. 目録の鍵を read-only の SELECT で取る:

```bash
psql "$PROD_DB" -At -F$'\t' -c "SELECT coalesce(canonical_url, resource_url) AS url, coalesce(method, 'GET') AS method, coalesce(resource_id, '') AS rid FROM x402_endpoints WHERE source <> 'vet402_delivery_ledger'" > keys.tsv
```

2. 書き込む SQL を作る（DB に繋がない。xona だけなら `--url https://api.xona-agent.com/token/pumpfun-trending` を足す）:

```bash
env -u DATABASE_URL npx tsx scripts/ingest-delivery-ledger.ts --catalog-keys keys.tsv --emit-sql ledger.sql
```

出力の `targetUrls`・`purchaseInserts`・`perUrl` を見る（鍵が 0 行なら止まる。全部が対象に見えるのを防ぐ）。

3. 中身を確かめる: 先頭が `BEGIN;`、末尾が `COMMIT;`。出品は `INSERT … ON CONFLICT (resource_key, source) DO UPDATE`、購入は `(network, lower(tx_hash))` が既にある行を `WHERE NOT EXISTS` で飛ばす `INSERT … SELECT`（出品の id は resource_key と source で引き直す）。`grep -c '^INSERT INTO x402_l1_purchases' ledger.sql` が `purchaseInserts` と同じ。

4. psql で流す（何度流しても同じ。途中で失敗したら全部戻る）:

```bash
psql "$PROD_DB" -v ON_ERROR_STOP=1 -f ledger.sql
```

確かめ: `curl -s 'https://vet402.com/api/v1/check?url=https://api.xona-agent.com/token/pumpfun-trending&method=GET'` が `not_in_catalog: false`・`recommendation: "BLOCK"`。/api/v1/observatory/state の `l1.attempts` ほかが流す前と同じ。

ドライバ経由の `--apply`（DATABASE_URL を渡せる試験 DB 用）も残してある。emit した SQL が `--apply` と同じ行を作ることは `tests/delivery-ledger-ingest.pg.test.ts` の「emit-sql」が確かめる。

dry-run の予測（2026-12-06 に公開の /check で数えた。本番 DB の dry-run が正）: method のある 102 URL のうち目録に無いのは 24 URL・2,307 件（xona 119 件・全部 HTTP 500）。method の無い Tempo（MPP）記録 1,058 件・51 URL は写さない（うち 10 URL は GET/POST とも目録に無い）。

## 注意

- 写した URL が後で目録に入ると、同じ resource_id の出品が 2 つになる（lookup は active と last_seen で 1 つ選ぶ）。次の dry-run ではその URL は対象から外れ、既に写した行は残る。
- `--apply` は毎日流してもよい（冪等）。新しい記録の分だけ入る。

## 試験

```bash
npx tsc --noEmit -p .
env -u DATABASE_URL npx tsx --test tests/delivery-ledger-ingest.test.ts
TEST_DATABASE_URL=postgres://localhost/<試験DB> npx tsx --test --test-force-exit --test-concurrency=1 tests/delivery-ledger-ingest.pg.test.ts
```

emit-sql の pg 試験: 同じ記録を `--apply` 相当（ingestDeliveryLedger）と、emit した SQL（postgres の simple query で 1 本流す）で別々に書き、x402_endpoints（resource_key・resource_url・source・method・network・pay_to・price_*・raw_accepts・status・delisted_at・canonical_url・resource_id・endpoint_hash・payee_id）と x402_l1_purchases（id と時刻以外の写した列すべて）が一致すること、2 回流しても行数が増えないこと、`--url` で絞れることを確かめる。SQL の 1 列を変えると「same endpoint and purchase columns」が落ちることを確かめた。ローカルで psql の道（keys を psql で取る → --emit-sql → psql -f）を実データ 9,981 件で 2 回流し、2 回目に行数が増えないことも見た。

pg 試験は、dry-run が書かないこと・目録にある URL を写さないこと・2 回目の apply が 0 件・公開の総数（state の l1・byChain・lifecycle・/reliability・export.csv・delivery.csv）が動かないこと・xona 相当が decide と check_x402_seller で BLOCK（not_in_catalog false）・届いた URL が BLOCK でないことを確かめる。述語を外す（常に真にする）と「public totals do not move」が落ち、`requestQuery` を書かないと BLOCK の 2 件が落ちることを確かめた。
