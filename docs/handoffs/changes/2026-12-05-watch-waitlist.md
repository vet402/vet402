## 2026-12-05 「この売り手を見張る」の受け口 /watch（H-WATCH-CTA）

- **何を**: `/watch?url=<売り手の URL>`（または `?host=`）に予約ページを足した。売り手ごとの知らせはまだ無いと書き、メールと売り手のホストを `POST /api/v1/waitlist` の interest `seller_watch`（ホスト必須・note の先頭行 `host=<ホスト>`）で残す。noindex。決済の口は無い。openapi と /docs/api の interest の列挙に `seller_retest` と `seller_watch` を足した。
- **なぜ**: 2026-12-05 オーナー承認の仮説 H-WATCH-CTA（.company/approval-queue.md）。特命A の Eliza プラグインが BLOCK と WARN の返事の末尾にこの URL を1行出す。/api/v1/watchlist は agent と wallet だけで、URL や売り手ホストは見張れないので、作る前に需要を数える。失敗条件は30日で登録0件。
- **影響**: 列もマイグレーションも足していない（interest は文字列）。集計は `select substring(note from '^host=([^\n]+)'), count(*) from waitlist_entries where interest='seller_watch' group by 1`。参照元はプラグイン側の `utm_source` を Plausible で数える。
