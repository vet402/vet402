## 2026-12-02 AI の引用の測り直しの準備

- **何を**: 統計の見出しを、HTML・FAQ・markdown で同じ文にした（読んだ時刻は分まで、セミコロンは無い）。返金頁の表題の直下に、払ったあとにエラーが返ったとき何をするかの一文を置き、FAQ の答えもその文から始まる。`public/llms.txt` の Key figures から 2026-11-25 という日付を外し、Freshness のセミコロンを句点にした。13問の FAQPage は 11/30 の main に既にあるので、新しい構造は足していない。測り直し（WebSearch）はしていない。
- **なぜ**: 2026-11-29 の点検は 13問中 0問だった。12/6 に人が同じ手順で測る前に、引用される文を1つにするため。手順は `~/Takeshi_Automation/output/vet402_progress/ai_citation/README.md` のまま。前週比は Q1〜Q13。Q14 は別に書く。
- **影響**: 公開の統計の見出し、返金頁の最初の段落、llms.txt。判定と DB は変えていない。コミット `cc8ae273` `3d3b64cf` `5fee4958`。
- **試験**: `npx tsc --noEmit` は exit 0。`env -u DATABASE_URL -u POSTGRES_URL TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test --test-concurrency=1 --test-force-exit tests/*.test.ts` は `ℹ tests 7212` / `ℹ pass 7185` / `ℹ fail 9` / `ℹ skipped 11`（exit 1）。失敗はカタログの閉じ方、月次凍結のハッシュ、`purchase_receipts` が無いための TRUNCATE で、この差分の外。`npm test` の既定の並列は、最初の約100件のあと CPU 0 のまま進まなかった。packages の試験は fail 0。packages の dist は戻して commit していない。
