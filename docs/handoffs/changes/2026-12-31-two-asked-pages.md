## 2026-12-31 「払ったのに 402」と「時間切れの後にもう一度払ってよいか」の 2 頁

**何を**: `/errors/x402-keeps-returning-402-after-payment` は、答え、貼れる 1 行（Base の authorizationState）、結果の表を先頭に置く。URL は変えない。`/x402/x402-payment-timed-out-retry` を新しく足し、エラーの索引の「Timed out, no answer」をこの頁へ向ける。どちらにも `.md` がある。

**なぜ**: 製品の名前を知らない AI が、この 2 つの問いで調べた時に、最初の画面で答えと次の手が分かるようにする。

**影響**: `AUTHORIZATION_STATE_HEAD_*` を `commands.ts` に足した。`MoneyCheck` は見出しを替えられる。支払いのコード、API、check-a-seller の頁は変えていない。`llms.txt` は 1 行足し、ほかの説明を短くして 40,000 バイト未満のまま。

**試験**: `tests/asked-pages.test.ts`、`tests/reach-pages.test.ts`。
