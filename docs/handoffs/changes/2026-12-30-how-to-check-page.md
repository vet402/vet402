## 2026-12-30 払う前の確かめ方の記事に、402 の読み方と read_402.py を足した

**何を**: `/blog/how-to-check-an-x402-api-before-paying`（と `.md`）を組み直した。答え → 鍵なしの 1 行 → 402 の 4 つの値 → 受取先への USDC の送金を Base で数える `read_402.py` → 自分の上限 → vet402 の記録 → `before_pay.py` → 確かめられない事、の順。台本は `src/lib/answers/read-402.ts`、その時の出力は `samples.ts` の `READ_402_SAMPLE`。
**なぜ**: 受取先を自分で確かめる方法と、本物の売り手の 402 の読み方を、この 1 頁で済むようにした。
**影響**:
- 売り手を読む見本の決まり: 転送を追わない、全体の時間と読む量に上限を置く、額は決まった形の整数だけを受ける。`/errors` の 402 を読む 1 行、`docs/answers` の 2 頁、`/docs/api` と `examples/x402-before-pay` の fetch、`/docs/python.md` も同じ決まりにそろえた。新しい見本もこれに合わせる。
- `read_402.py` はヘッダーと本文の offer を両方並べる。中身が全く同じ物は 1 回だけ。`before_pay.py` は x402 v2 のヘッダーだけを受ける。
- `read_402.py` は公開の RPC（base-rpc.publicnode.com、1 回 50,000 ブロックまで）に頼る。答えが無い時は「数えていない」と言って止まり、0 件とは言わない。
- `answers-refresh.ts` は `READ_402_SAMPLE` を書き換えない。台本か売り手の 402 が変わったら、頁の台本をそのまま動かして全部の欄を替える。`tests/how-to-check-page-1230.test.ts` が、載せた出力と今の台本の書式が同じ事を見る。
- 台本の試験は `tests/_page-script-world.py`（この機械の本物の HTTP サーバー）で動かす。
- `/docs/python.md` のプログラムを変えた。uv のある機械で全場面を通し、`TESTED_SHA256` を替えた。120 秒の上限は署名の前だけで、署名の後は 600 秒まで待つ。署名の直前に `buy.py.pending`（URL と offer）を作り、答えを `buy.py.answer` に残してから消す（画面には bytes で出す）。残っていれば、中身が何でも（空・壊れた・別の URL）次の回は署名しない。書けない場所でも署名しない。署名した要求を送る前に終わった時は消す。
- `/docs/python.md` の長さの上限は 1,200 から 1,600 トークンへ（二重払いを防ぐ行の分）。
- 記事の更新日は `posts.ts` の `BEFORE_PAYING_UPDATED`。
