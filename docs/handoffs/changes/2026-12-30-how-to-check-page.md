## 2026-12-30 払う前の確かめ方の記事に、402 の読み方と read_402.py を足した

**何を**: `/blog/how-to-check-an-x402-api-before-paying`（と `.md`）を組み直した。答え → 鍵なしの 1 行 → 402 の 4 つの値 → 受取先への USDC の送金を Base で数える `read_402.py` → 自分の上限 → vet402 の記録 → `before_pay.py` → 確かめられない事、の順。台本は `src/lib/answers/read-402.ts`、その時の出力は `samples.ts` の `READ_402_SAMPLE`。
**なぜ**: 前の頁は、受取先を自分で確かめる方法が無く、402 の読み方も vet402 自身の URL の例だけだった。
**影響**:
- `read_402.py` は公開の RPC（base-rpc.publicnode.com、1 回 50,000 ブロックまで）に頼る。答えが無い時は「数えていない」と言って止まり、0 件とは言わない。
- `answers-refresh.ts` は `READ_402_SAMPLE` を書き換えない。台本か売り手の 402 が変わったら、頁の台本をそのまま動かして全部の欄を替える。`tests/how-to-check-page-1230.test.ts` が、載せた出力と今の台本の書式が同じ事を見る。
- 記事の更新日は `posts.ts` の `BEFORE_PAYING_UPDATED`。
