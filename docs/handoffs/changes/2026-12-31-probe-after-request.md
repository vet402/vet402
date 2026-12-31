## 2026-12-31 購入直後の売り手申し込み L0（probe-after-request）

- なぜ: 売り手申し込みで買った出品は、coverage の先頭 40 や毎時 L0 が回るまで `l0_unverified_not_probed` の WARN が残り得た。L1 購入 cron の末尾で、直近 24 時間の申し込み購入のうち購入時刻より後に L0 行が無い endpoint を最大 10 件だけ測る。
- 触った: `src/lib/observatory/seller-request-probe.ts`（新規）、`priority-retest.ts`（L0 読み書きの共有）、`src/app/api/cron/l1-purchase/route.ts`（`sellerRequestProbes` を summary に足す）、`tests/seller-request-probe.pg.test.ts`。
- 守った: 判定式・支払いなし・盲検除外・240 秒以降は probe 0 件・購入の 500 は従来どおり。