## 2026-12-30 LangChain の agent に x402 の支払いを足す頁を置いた

**何を**: `/docs/langchain`（人の頁）と `/docs/langchain.md` に、`safePay` を `@langchain/core` の `tool()` で包んだ 1 本のファイルを載せた。お金を使わない試験は `/docs/langchain-test.md`（文字だけの頁。人のブラウザは `/docs/langchain` へ）。`/docs/safe-pay` には、読み違えやすい理由の符号の小さな表と `createMemoryPaymentJournal` の 1 行を足し、同じ事を 2 度言う文を削って字数の上限（20,217 字）に収めた。道具は SDK 0.16.0 の `checkBalance` を使い、USDC の足りない財布では署名しない。
**なぜ**: 手順が無く、読んだ AI が仕事の名前・答えの保存・同時の呼び出しを自作していた。払わずに試す例も無かった。
**影響**: 頁のコードを変えたら、`tests/langchain-page-1230.test.ts` の `TESTED_SHA256` の上に書いた手順で、npm の langchain と @vet402/sdk で動かしてから値を替える。CI は @langchain/core を使わず、`tool()` だけを同じ形の小さい物に替えて動かす。
