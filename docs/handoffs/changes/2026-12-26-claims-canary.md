## 2026-12-26 公開主張の見張り: 鍵・読み直し・割合の式

- **何を**: `npm run claims:canary` は `VET402_MONITOR_API_KEY` があれば vet402 自身の `/api/v1/` にだけ付ける。同時に読むのは 4 本まで、読めなかった URL だけもう 1 回読み、2 回目で読めた URL を `retried` に出す。時間切れは 60 秒。`docs/claims.yaml` の式に `<path> < <n>% of <path>` を足し、`audit_e_method_undeclared_is_not_the_main_cause` を件数（100 未満）から割合（publishedUnverified の 1% 未満）に変えた。
- **なぜ**: 鍵なしの日の無料枠を使い切ると 402 になり、読めない物が偽に見えた。冷えた `/accuracy` は 35 秒かかり、30 秒で切れていた。件数の線は、目録が増えるだけで偽になり、主張（主因ではない）を測っていなかった（2026-12-26 の実測は 136 件、publishedUnverified は 84,866 件）。
- **影響**: 見張りだけ。公開面の文と API は変わらない。鍵が無い所では今までどおり鍵なしで読む。
