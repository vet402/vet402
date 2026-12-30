## 2026-12-30 売り手が最初に読む頁と、測り直しの頼み方の統一

**何を**: `/docs/get-found`（と `.md`）を足した。402 に入力と出力を宣言する動くコード、公開前の3つの確かめ、CDP Bazaar に載る条件、vet402 が読む目録の表、最初の記録までの定時の表、買う順番の短い答え、測り直しの頼み方を1頁に置く。`/docs/sellers.md`・`/docs`・`/sellers/plan` から案内する。`/api/v1/diagnose` の `not_checked` に `input_declaration` を足し、`retest.request_url` を GitHub の issue から `/sellers/plan?host=…#free-remeasure` に変えた。
**なぜ**: 有料 API を出したばかりの売り手の役で AI に使わせたら、見つけてもらう方法と記録が出る時期が読めず、頼み方も2通りあった。
**影響**: 答えの形は同じ（`not_checked` に1行増え、`request_url` の値が変わる）。買う順番・決済の道は変わらない。時刻・額・欄の名は `tests/get-found-1230.test.ts` が `vercel.json` と `src/lib` の値に突き合わせる。`Accept: text/plain` では文字を返さない（`tests/ai-entry-1228.test.ts` の決まりどおり）。文字が要る道具は `text/markdown` を送る。
