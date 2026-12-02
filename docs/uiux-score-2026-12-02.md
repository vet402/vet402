# UI/UX 採点（2026-12-02、12/21 の前倒し）

採点日時: 2026-12-02 朝（JST）。対象は本番 `https://vet402.com` の `/`、`/sellers`、`/pricing`、`/signup`、`/docs/api`、`/status`。読むだけ。本番 DB には繋いでいない。

## 物差し

11/29 の U12 で測る前に固定した 10 軸（`rubric_fixed.md`。各軸 5 項目、1 項目 2 点、総合は軸の点 × 重み / 10）。重みは A1 12、A2 10、A3 12、A4 12、A5 10、A6 10、A7 10、A8 8、A9 8、A10 8。合計 100。

元の `UIUX_REVIEW.md`（65 点）はこの作業環境に無い。11/29 の中間 89.0 も、そのファイルが手元に無いため作り直した物差しだと明記されている。今回はその作り直した 10 軸を使う。65 や 89 との差を改善量として読まない。

未確認の項目は点にしない。下限は未確認を 0 点にして 100 点満点で割った値。確認できた項目だけの点は、未確認の重みを分母から外した値。

## 総合

| 読み方 | 点 |
|---|---|
| 下限（未確認を 0） | **65.2 / 100** |
| 確認できた項目だけ | **65.2 / 68.4 = 95.3** |

確認できた不合格は A10 の 2 項目（em dash、頁ごとの OGP）だけ。65.2 は Lighthouse と幅 390 の実測が無いための下限で、11/29 の 65 点や 89.0 と同じものではない。76 点との比較は、A7 を測ってから行う。

## 軸

| 軸 | 重み | 合格 | 不合格 | 未確認 | 下限の加重 |
|---|---|---|---|---|---|
| A1 デザイン | 12 | c2, c5 | | c1, c3, c4 | 4.8 |
| A2 ナビと主ボタン | 10 | c1–c5 | | | 10.0 |
| A3 数字 | 12 | c1–c5 | | | 12.0 |
| A4 判定 | 12 | c1 | | c2, c3, c4, c5 | 2.4 |
| A5 料金 | 10 | c1–c5 | | | 10.0 |
| A6 開発者の導入 | 10 | c1–c5 | | | 10.0 |
| A7 性能 | 10 | | | c1–c5 | 0 |
| A8 a11y とモバイル | 8 | c3, c4, c5 | | c1, c2 | 4.8 |
| A9 信頼とプライバシー | 8 | c1, c2, c3, c5 | | c4 | 6.4 |
| A10 ブランド | 8 | c1, c2, c5 | c3, c4 | | 4.8 |

A2 の c3 は HTML に Menu ボタンがあることまで。幅 390 で見えることはスクリーンショットしていない。A4 の c1 はホームの購入カードが Delivered / Yes と文字で出ていることまで。貼り付け後の ALLOW / WARN / BLOCK は押していない。

### 根拠（実測）

- 6 頁とも HTTP 200。ヘッダーの並びは 6 頁で同じ: vet402、Check、Records、Docs、Pricing、Dashboard、Get API key。`Free key (extra scores)` は 0。
- `/docs/api` の gzip 転送は 130,181 バイト（600 KiB 以下）。`GET /api/v1/check?url=https://llm.gedx402.com/v1/chat/code` は HTTP 200。
- `/docs/api` と `/docs/mcp` の冒頭に Quickstart。コピーボタンあり。
- 料金頁に webhook、watchlist、score history の差、キーなしの seller check、Which plan fits、Billing, tax, and refunds。OpenAPI の Free 3,000 / Pro 50,000 / Scale 500,000、webhook 1/5/25、watchlist 10/50/500 と一致。キーによる強制は見ていない。
- ホームと `/observatory/state` と `GET /api/v1/observatory/state` の settled 16,655、delivered 15,249 が一致。用語集に「16,655 settled purchases went to 10,281 endpoints」がある。ホームから用語集へのリンクは 12。
- `/trust` は 200。Methodology、Accuracy、Corrections、glossary、Integrity へ行ける。MRR は本文に無い。`/for/agent-developers` にコピーボタンと Get API key。
- 6 頁の HTML に clarity.ms も外部 script も無い。h1 は各 1。`lang="en"`。img は 0。
- OGP: `/`、`/pricing`、`/docs/api` は頁ごとの画像。`/sellers`、`/signup`、`/status` は同じ `/opengraph-image.png`。
- `/docs/api` の理由コード表の「判定なし」は em dash。署名例 `vet402.com — verified payee registration` も em dash。料金頁の本文にセミコロンが 8 つ。`/status` の定義は `ok . Scoring` のように句点が語から離れていた。`/sellers` は索引ホストをカンマ区切りの 1 段落に 12 件出していた。

## 採点の型

件数: Important 3 / Nit 2 / Pre-existing 4
基準: 50 項目（10 軸 × 5）。採点役: このセッション（実装の前に本番 HTML を読んだ。別エージェントには分けていない）。ぶれ確認: 2 回目は回していない。
往復: 1 回目。

Important

1. A10 c4。`/sellers`、`/signup`、`/status` の og:image が共有 PNG。
2. A10 c3。`/docs/api` に em dash。
3. `/status` の ok / degraded / error の文が句点の前で切れている。

Nit

1. `/pricing` の説明文のセミコロン。
2. `/sellers` のホスト名の横並び。

Pre-existing（今回直さない）

1. 理由コードの `EFFECT_LABEL.none` は `—`。監視（`tests/canary-scraped-marks.test.ts`）がこの文字を読む。
2. 署名メッセージ `vet402.com — …` は署名バイトそのもの。
3. API の disclaimer `Scores are opinions; L0–L2 are measurement records.` は応答の文。
4. `/signup` の `Paid plans are for business use; where consumer law applies, it prevails.` は利用規約と同じ PMF85 の文（`tests/legal-pmf85-1116.test.ts`）。

## このブランチで直すもの（本番にはまだ出ていない）

- `/status` の定義を 3 項目の箇条書きにする。
- `/sellers` の索引ホストを折り返す一覧にする。
- `/pricing` の説明と `/docs/api` の Availability のセミコロンを文に分ける。
- `/signup`、`/status`、`/sellers` に頁ごとの OGP を足す。

## 確かめられなかったこと

- Lighthouse（性能、a11y、Best Practices、SEO、LCP）。
- 幅 390 の横スクロール、Menu の見え、Try an example から結果までの時間。
- 売り手詳細頁の最初の画面（判定、件数、取引、コピー欄）と L0 / L1 / L2。
- 紺とセリフの計算スタイル。段落の等幅。
- Cookie の有無（HTML に第三者 script が無いことまで）。
- 料金上限の実際の強制（キーが要る）。
