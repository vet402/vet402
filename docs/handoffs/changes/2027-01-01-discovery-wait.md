## 2027-01-01 発見の口は、書き出しの枠が空くまで少し待つ

- **何を**: `/discovery/resources`・`/api/v1/delivery/by-resource`・`/api/v1/delivery/annotate` は、控えの無いサーバーで export の枠が埋まっている時、最大 8 秒待ってから読む（`getDeliveryFeedSnapshotWaiting`）。
- **なぜ**: デプロイの直後に CSV の書き出しと重なると、この口が 503 export_busy を返していた。
- **影響**: 枠は全体で 1 本のまま。DB が読めない時と、待っても空かない時は今までどおり 503 と Retry-After。
