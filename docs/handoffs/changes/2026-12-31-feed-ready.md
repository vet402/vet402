## 2026-12-31 配達データの頁を、CSV の書き出しと別に出す

## 何を

- `GET /api/v1/observatory/delivery-feed` から全体1本の export スロットを外し、`statement_timeout`（10秒）と IP 30回/分で DB を守る。
- 応答に `next_url`（完全 URL、`limit`・`delivery` 継承）を追加。`next` は維持。
- 余分なクエリ名の案内: `cursor` / `page_token` / `starting_after` / `next` → `after`、`page_size` / `per_page` → `limit`（`guess` on route）。
- OpenAPI・`api-endpoints-data`・試験を同期。`info.contact.email`・`info.x-guidance`と、paid/check・paid/find・rwa/paid/base/facts の 200 の schema（無料の口と同じ `FindDocument`・`RwaFactsDocument` を参照）。

## 鍵の宣言（`security` を書いていない操作は全体の既定 = 鍵が要る）

route の実装と突き合わせた。鍵を読まないのに既定に頼っていたのは3つで、`security: []` を足した: `mandate/verify`・`parent-order-ref/verify`・`verify-agreed-terms`（どれも `publicRateLimit` だけ）。
残りは `authenticateApiRequest` か `authorizeApiRequest` を呼ぶので既定のまま: agents score・history、wallets score、payees score・history-flags・verdict-fast、scores/batch、payments/x402、events outcome、webhooks、watchlist、graph/payto、observatory/watch。`billing/pro/usdc` は `src/lib/billing/pro-usdc-handler.ts` の中で鍵を読む。

## acquireExportSlot の分け方

| 種別 | 経路 | 枠 |
| --- | --- | --- |
| JSON 頁（上限あり） | `delivery-feed` | 使わない（statement_timeout） |
| 全件 CSV / 重い書き出し | `observatory/export.csv`, `delivery.csv`, `l0/export.csv`, `sellers/export.csv`, `reports/csv/{month}` | 従来どおり全体1本 |
| 内部キャッシュ | `sellers-feed-cache`, `alternatives/cache` | 従来どおり（公開 HTTP ではない） |

## 試験

- `tests/delivery-feed-query.test.ts` — `cursor` → `did_you_mean: after`、`next_url` 組み立て
- `tests/delivery-feed.pg.test.ts` — export 枠占有中も 200、`next_url` で3頁以上
