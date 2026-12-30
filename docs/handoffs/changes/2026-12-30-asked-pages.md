## 2026-12-30 AI が検索で開く 4 問いを、最初の画面で答える

**何を**: `/x402/check-a-seller` は支払いヘッダ無しの `curl -si` で 402 と PAYMENT-REQUIRED を読む手順を先頭にし、`GET /api/v1/check` は「Check by URL」節へ。`/errors/x402-keeps-returning-402-after-payment` は題と lead を「払ったのに 402」「お金は動いたか」にし、MoneyCheck を先頭付近へ（URL は据え置き）。新規 `/x402/claude-cursor-spending-limit`（`npx vet402 setup` の実手順・上限・鍵の置き場、詳細は `/docs/wallet` へリンク）。新規 `/x402/x402-payment-timed-out-retry`（authorization / transaction チェックを先、vet402 は後。失敗辞典の timeout 行はこの頁へ）。

**なぜ**: 名前を知らない AI が登録も支払いもせず、貼れるコマンドから始められるようにする。vet402 の無料 check はその流れの一部。

**影響**: `public/llms.txt` は 2 行足して他を短縮し 40,000 バイト未満を維持。`docs/openapi.yaml`・支払い API・プライバシー頁は未変更。`docs/answers/x402-timeout-safe-retry.md` は別物のまま。

**試験**: `tests/asked-pages.test.ts` を追加。`reach-pages`・seo 系は 402 先頭と 4 手順に合わせて更新。変異: `TIMED_OUT.path` の差し替えと `.md` のプローブコマンド差し替えで `asked-pages` が落ちることを確認済み。