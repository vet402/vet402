## 2026-12-29 公開データの台帳の写しも、払わない確認（L0）の対象に入れる

- なぜ: source = `vet402_delivery_ledger` の出品は L0 の候補に入らず、確認の行が 1 つも無かった。購入が続けて届いていても、判定は `l0_unverified_not_probed` の WARN のままだった。
- 変えた所: `l0CoverageTierSourceSql()`。coverage の回だけ、決済した購入のある台帳の写しを通す（依頼レーンと同じ条件）。evm / keeta の写しは外したまま。c1・c2・all の回、L1 の候補、公開の掲載数、coverage7d は変えていない。
- 公開の件数: 日次の L0 の件数（metrics-rollup）には足さない（/state と同じ母集団）。L0 の export には前から行があり、確認の結果が入るようになる。
- 規則は変えていない。確認が pass になった出品は、今の規則のまま判定が決まる。
- 試験: `tests/l0-coverage-seller-retest-request.pg.test.ts`、`tests/l0-coverage-seller-retest-request.test.ts`。
