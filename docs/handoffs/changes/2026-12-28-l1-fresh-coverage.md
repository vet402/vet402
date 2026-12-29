## 2026-12-28 記録を切らさない L1 購入の回（`/api/cron/l1-coverage`・既定は off）

## What

- `/api/cron/l1-coverage` を足した（UTC 3:50・9:50・15:50・21:50、1 回 30 件まで）。`runL1Batch({ onlyCoverage: true })` を使い、ほかの枠の候補は引かない。
- 買う順と上限の値は `src/lib/observatory/l1-coverage.ts` の定数が正典。
- 1 日の上限と、同じ出品の重複は、予約の 1 文の中でも `x402_l1_spend_pool_daily` の行で数える（lease の内側の二重の守り。ほかの回の文は変わらない）。
- 公開の売り手の頁に、この枠の名は出さない。次の購入の目安の文は、普段の掃引の日付だと分かる形にした。
- 既存の関門はそのまま: 共有の日次予算・売り手ごと・実績のない売り手・初回購入の枠・停止の印・残高・`l1-purchase` の lease・重複の窓。

## 環境変数（どれも未設定なら何も起きない）

| 名 | 値 | 働き |
|---|---|---|
| `L1_COVERAGE_MAX_PER_DAY` | 120 まで | 下の額と両方が正の値の時だけ動く |
| `L1_COVERAGE_MAX_USD_PER_DAY` | 1.00 まで | 同上 |
| `L1_COVERAGE_ASKED_HOSTS` | `on` | 聞かれた host（`host_lookup_daily`）を使う。プライバシーの頁に使い道を書いた後だけ on にする |

## 公開の文

- `/methodology` と売り手の頁は、窓と次の日付が普段の掃引の分だけだと書く。off でも on でも正しいので、on にする時に足す文は無い。
- `L1_COVERAGE_ASKED_HOSTS` は、プライバシーの頁に使い道を書いた後だけ on にする。

## 準備の時間（別の commit）

- refresh の候補は、出品を id で 1 行ずつ引く形にした（返す行と並びは同じ）。`censusRemaining` は件数の記録だけなので、ほかの問い合わせと並べて読む。

## 残り

- 普段の回は、購入を始められる時間を最悪の 1 件分だけ二重に引いている（`l1PurchaseDeadlineMs` と `canStartAnotherPurchase`）。直すと支出が増えるので触っていない。
- 初回購入の枠と実績の無い売り手の枠は普段の回と分け合う。
- `tests/l1-async-result-follow.test.ts` の、届いた行の述語を呼ぶ数を 4 から 5 にした（own_chain の時と同じ。候補の問い合わせが 1 つ増えたため）。
