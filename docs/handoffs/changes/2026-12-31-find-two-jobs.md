# 2026-12-31 find-two-jobs

## 背景

`q=news summary` で Base の news summary 売り手が消え、Solana のページ要約だけが残っていた。宣言の `example` に説明文が入っている出品は、query にそのまま載り `ready_with_your_values` になっていた。

## 変更

- `src/lib/find/terms.ts`: summarize と news など情報用途が並ぶとき、情報側を必須にし、summarize は順位のみ。`summarize this pdf` 系は従来どおり。
- `src/lib/find/fit.ts`: news + summarize の仕事で、説明が news summary を言う出品を同じ fit 内で上げる。
- `src/lib/find/declared-call.ts`: 説明文・e.g.・型と合わない見本を query に入れず `declared.unmarked` に note として載せる（`valueLooksLikeFieldDescription`）。
- `src/lib/short-url/find-answer.ts`: 文の口「The seller describes … but gives no example value」。

## 試験

- `tests/find-two-jobs-1231.test.ts`

監督の足し: 実物の売り手（説明文を queryParams に書き、schema の properties は空）では最初の版が効かなかったので、欄の宣言が無い見本も文の形で見分ける。説明文だった入力は必須でなければ unmarked、必須なら required のまま、説明を note に添える。
