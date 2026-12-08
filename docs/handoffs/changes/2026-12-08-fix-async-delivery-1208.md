## 2026-12-08 202 Accepted と支払い後の応答なしを、売り手を責める数から外す（規則 2026-12-08.1）

- **何を**: お金が動いた 202 Accepted と、支払い付きの要求に HTTP の答えが無い行（売り手の側（確定）を除く）を、判定の `l1_paid_not_delivered`・`settled_not_delivered_30d`・sellers.json の配達率（式名 `v1.1-wilson95`）・公開集計の `l1.settledNotDelivered` から外した。払う側には新しい理由 `l1_paid_result_unseen`（WARN・`allow_without_l1` でも免除しない）で残す。公開集計には `l1.settledResultUnseen` を足した。判定規則の版 2026-12-08.1（`rules-version.ts` の `LATER_RULES_ROWS`）。find の順位の式名は分母が変わらないので `v1.0-wilson95` のまま（`FIND_RATE_FORMULA`）。
- **なぜ**: vet402 は 202 の後に結果を取りに行かず、待ちは 20 秒で切る。どちらも売り手が届けなかった証拠にならない。本番の読み取り（12/08・直近 30 日）では、`l1_paid_not_delivered` の 37 掲載のうち 32 が、最後の配達より後の未配達が全部この形だった。
- **影響**: 判定の推奨は変わらない（32 掲載は WARN のまま・理由が `l1_paid_not_delivered` から `l1_paid_result_unseen` に入れ替わる）。sellers.json の `settled_not_delivered_30d` と配達率の下限が、この形の行がある掲載で変わる。`/api/v1/observatory/state` の `l1.settledNotDelivered` は小さくなり、差は `l1.settledResultUnseen`。`l1Rates` の分母は変えていない。
