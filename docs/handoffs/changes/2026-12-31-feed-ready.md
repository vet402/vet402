# feed-ready (2026-12-31)

## 何を

- `GET /api/v1/observatory/delivery-feed` から全体1本の export スロットを外し、`statement_timeout`（30s）と IP 30回/分で DB を守る。
- 応答に `next_url`（完全 URL、`limit`・`delivery` 継承）を追加。`next` は維持。
- 余分なクエリ名の案内: `cursor` / `page_token` / `starting_after` / `next` → `after`、`page_size` / `per_page` → `limit`（`guess` on route）。
- OpenAPI・`api-endpoints-data`・試験を同期。`info.contact.email`・`info.x-guidance`・操作ごとの `security`・paid 系の `x-payment-info.protocols` と 200 schema。

## acquireExportSlot の分け方

| 種別 | 経路 | 枠 |
| --- | --- | --- |
| JSON 頁（上限あり） | `delivery-feed` | 使わない（statement_timeout） |
| 全件 CSV / 重い書き出し | `observatory/export.csv`, `delivery.csv`, `l0/export.csv`, `sellers/export.csv`, `reports/csv/{month}` | 従来どおり全体1本 |
| 内部キャッシュ | `sellers-feed-cache`, `alternatives/cache` | 従来どおり（公開 HTTP ではない） |

## 試験

- `tests/delivery-feed-query.test.ts` — `cursor` → `did_you_mean: after`、`next_url` 組み立て
- `tests/delivery-feed.pg.test.ts` — export 枠占有中も 200、`next_url` で3頁以上

## x402scan

ローカルで `data/listings/openapi.json` を HTTP 配信し `@agentcash/discovery` の L2 を確認すること（`agc2` 道具）。目標: `L2_ROUTE_COUNT_HIGH` のみ。