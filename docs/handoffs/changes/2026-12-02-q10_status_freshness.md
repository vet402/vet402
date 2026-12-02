## 2026-12-02 /status 初回 TTFB の冷え

- **何を**: `getStatusHistory` を shell（最新・最古の 2 クエリ）と days（30 日窓）に分割。`/status` の TTFB は `getStatusHistoryShellCached` のみ await。30 日表は `StatusThirtyDayHistory` を Suspense で stream。`primeStatusPageReads()` が days と chain freshness を shell と並行開始。`getChainFreshnessCached` を `react` の `cache()` で 1 リクエスト 1 回に。section 1 は「Status row read」、section 3 は「Daily rows read」と読んだ時刻を出す。
- **なぜ**: #324 の 60 秒 `unstable_cache` でもキャッシュ空の初回は約 1 秒（2026-12-01 実測）。重いのは 30 日窓の行読みと chain RPC で、shell だけなら 2 本の `limit(1)` に収まる。section 2 と同様、初回 TTFB から外す。
- **影響**: 鮮度表示（chain 表・`readAt`・settlements index 見出し）はそのまま。60 秒キャッシュ窓は維持。cold isolate の 2 回目以降は従来どおり。vet402 未デプロイのため本番 TTFB の再計測は vet402 部門に委ねる。verified: unit と status-history pg（`TEST_DATABASE_URL=postgres:///vouch_test`）