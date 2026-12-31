## 2026-12-31 配達データの頁を、CSV の書き出しと別に出す

## 何を

- `GET /api/v1/observatory/delivery-feed` から全体1本の export スロットを外し、`statement_timeout`（10秒）と IP 30回/分で DB を守る。
- 応答に `next_url`（完全 URL、`limit`・`delivery` 継承）を追加。`next` は維持。
- 余分なクエリ名の案内: `cursor` / `page_token` / `starting_after` / `next` → `after`、`page_size` / `per_page` → `limit`（`guess` on route）。
- OpenAPI・`api-endpoints-data`・試験を同期。`info.contact.email` と `info.x-guidance` を足した。paid/check の 200 は `CheckSellerDocument` に任意の `history` を足したもの。paid/find の 200 は `FindDocument` に任意の `charged` を足したもの。無料の rwa と `rwa/paid/base/facts` の 200 は `RwaFactsDocument`。

## 鍵の宣言（`security` を書いていない操作は全体の既定 = 鍵が要る）

route の実装と突き合わせた。鍵を読まないのに既定に頼っていたのは3つで、`security: []` を足した: `mandate/verify`・`parent-order-ref/verify`・`verify-agreed-terms`（どれも `publicRateLimit` だけ）。
残りは鍵を読むので既定のまま。同じ宣言を操作ごとに書き足しても、x402scan の検査器（@agentcash/discovery 1.7.5）の警告は変わらなかった（HTTP の bearer を読まない）ので、書き足さない。

| 方法 | 口 | 宣言 | 実装の行 |
| --- | --- | --- | --- |
| GET | `/api/v1/agents/{agentId}/score` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| GET | `/api/v1/wallets/{address}/score` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| GET | `/api/v1/payees/{address}/score` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| POST | `/api/v1/scores/batch` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| POST | `/api/v1/payments/x402` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| GET | `/api/v1/agents/{agentId}/history` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| POST | `/api/v1/events/{trustEventId}/outcome` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| GET | `/api/v1/webhooks` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| POST | `/api/v1/webhooks` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| DELETE | `/api/v1/webhooks/{id}` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| GET | `/api/v1/watchlist` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| POST | `/api/v1/watchlist` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| POST | `/api/v1/watchlist/sellers` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| DELETE | `/api/v1/watchlist/{id}` | 鍵が要る（既定） | `await authenticateApiRequest(request)` |
| GET | `/api/v1/graph/payto/{address}` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| POST | `/api/v1/mandate/verify` | 鍵なし（`security: []`） | `await publicRateLimit(request, "mandate-verify", RL_LIMIT, RL_WINDOW_MS)` |
| POST | `/api/v1/parent-order-ref/verify` | 鍵なし（`security: []`） | `await publicRateLimit(request, "parent-order-ref-verify", RL_LIMIT, RL_WINDOW_MS)` |
| POST | `/api/v1/verify-agreed-terms` | 鍵なし（`security: []`） | `await publicRateLimit(request, "verify-agreed-terms", RL_LIMIT, RL_WINDOW_MS)` |
| GET | `/api/v1/payees/{address}/history-flags` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| GET | `/api/v1/payees/{address}/verdict-fast` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| GET | `/api/v1/observatory/watch` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| POST | `/api/v1/observatory/watch` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| DELETE | `/api/v1/observatory/watch` | 鍵が要る（既定） | `await authorizeApiRequest(request, 1)` |
| POST | `/api/v1/billing/pro/usdc` | 鍵が要る（既定） | `await (deps.authenticate ?? authenticateApiRequest)(request)` |

## acquireExportSlot の分け方

| 種別 | 経路 | 枠 |
| --- | --- | --- |
| JSON 頁（上限あり） | `delivery-feed` | 使わない（statement_timeout） |
| 全件 CSV / 重い書き出し | `observatory/export.csv`, `delivery.csv`, `l0/export.csv`, `sellers/export.csv`, `reports/csv/{month}` | 従来どおり全体1本 |
| 内部キャッシュ | `sellers-feed-cache`, `alternatives/cache` | 従来どおり（公開 HTTP ではない） |

## 試験

- `tests/delivery-feed-query.test.ts` — `cursor` → `did_you_mean: after`、`next_url` 組み立て
- `tests/delivery-feed.pg.test.ts` — export 枠占有中も 200、`next_url` で3頁以上
