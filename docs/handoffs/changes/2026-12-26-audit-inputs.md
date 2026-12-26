## 2026-12-26 audit-inputs r3

r3: smoke は `FAILED_CHECKS:` 行で落ちた検査名を出す。uptime は種類（monitor/public）を FAIL マーカー 4 行目に書き、DEGRADED_MONITOR と monitor だけの早期 exit を廃止（ブロック間隔・ページ速度は常に走る）。402index の `readExternalJson` 失敗は page_failed。説明文の空文字はそのまま返す。arc-gateway 除外表に相手名と本文上限を明記。監視の検査そのものが動かない時（401・403・503 以外）は monitor-probe とし、公開面と同じく6時間ごとに知らせ続ける。well-known の manifest が読めない時は理由を残し、そのホストは未完了のまま。変異 11 本。

試験: audit-inputs-*・observatory-catalog・seller-well-known・l1-runner-characterization・tsc・変異スクリプト。pg: notify/recover-deadline（vouch_inputs）。
