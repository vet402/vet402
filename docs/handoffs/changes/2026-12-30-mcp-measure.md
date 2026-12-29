## 2026-12-30 MCP の接続と最初の答えを結ぶ

**何を**: `/mcp` は `initialize` の答えに乱数の `Mcp-Session-Id` を付ける（`src/lib/kpi/mcp-steps.ts`）。客が付けて返すと、`funnel_events` の行が接続ごとにまとまる。旗 `ENTRY_STEPS_ENABLED=true` の時だけ、接続・道具一覧・答え・失敗の理由の語も残し、REST の 400 と 404 の理由、鍵なしの呼び手が週に最初に使った口、`/find/<言葉>` の回数を日の合計で残す（`src/lib/kpi/entry-counts.ts`）。毎分の枠で断った MCP の要求は、接続ごとの行にせず日の合計だけに足す（印は呼び手が選べるので、行が際限なく増える）。
**なぜ**: 接続の数と答えの数が別々で、入口を直しても効いたか分からなかった。2026-07-28 版の仕様は接続の印と `initialize` を無くし、Claude Code 2.1.358 はその版で話すので、その客は日の合計で数える。
**影響**: 新しい表も列も無い（`funnel_events` と `site_events_daily`）。答えの本文と状態コードは変わらない。印を覚えないので、知らない印・古い印・印なしにも同じ答えを返し、DELETE は 405 のまま。巡回と社内の確認には印を出さない。社内の確認は、`kizuna-` で始まる名乗りと、決まった名前の自社の監視（`src/lib/api/client-usage.ts` の `SELF_MONITOR_NAMES`。`vet402-claims-canary` など）。印の発行は `MCP_SESSION_ID_ENABLED=false` で止まる。`ENTRY_STEPS_ENABLED` は、`/legal/privacy` に説明が載るまで入れない。`funnel_events.tool_name` に `/` がある行は段の行で、道具の呼び出しの行ではない（`scripts/sql/kpi-trust-layer.sql` の view は除く）。
