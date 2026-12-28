## 2026-12-28 x402 の困りごとの文を題にした頁と、確かめ方の頁の答えを先頭に

**何を**: `/errors/x402-keeps-returning-402-after-payment`（と `.md`）を足した。原因 6 つごとに、見える物・金は動いたか・確かめ方・直し方。文は `src/lib/x402-errors/still-402.ts`。`/errors` の表と `/errors.md` に「金は動いたか」「次にする事」。`/x402/check-a-seller` は題と冒頭（手順 3 行と 1 行のコマンド）、`/x402/ways-to-check-a-seller` は種類ごとの比較の表、`/x402/refunds` は最初の 1 文。届いた率の分母の 1 文（`src/lib/observatory/delivery-share-note.ts`）を 4 つの頁に置いた。

**なぜ**: 困った AI は困りごとの文そのもので検索し、題と冒頭が答えになっている頁を引く。届いた率は頁ごとに分母が違うので、違いを同じ文で言う。

**影響**: 頁の数字と SQL は変えていない。`/errors/[slug]` の「金は動いたか」の節は `src/components/errors/MoneyCheck.tsx` へ移した（出る物は同じ）。`CHECK_SELLER` の題を変えたので、題を持つ試験の文字列も新しい題にした。
