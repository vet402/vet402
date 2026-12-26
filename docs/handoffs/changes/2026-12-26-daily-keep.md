## 2026-12-26 日別の件数（settlement_daily）を 400 日残す

- 既定を 45 日から 400 日にした（src/lib/settlements/rollup.ts の DAILY_RETENTION_DAYS）。1年前の同じ月まで、財布ごとの件数を GET /api/v1/after-pay/wallet-month で出せるようにするのが目的。取引ごとの行は今までどおり 30 日。
- すでに消えた日は戻らない。本番の日別の行は 2026-11-10 からある。400 日ぶんそろうのは 2027-12 の半ば。
- 買い手の生涯の初回観測（buyer-facts.ts の first_seen）が、より古い日まで戻る。初めて見た日が7日より新しい時の WARN は、45日より前に払った事のある財布では出にくくなる。
- 量: 本番の実測で 1 日およそ 6,500 行・5.6 MB。直近 30 日は生行のままなので、満ちた時は 371 日ぶん・約 2.0 GB。
- 公開の文: /docs/api と openapi.yaml の「45 days」を「400 days」に。
- data/listings/openapi.json は作り直した。差分の大半は、今日までに openapi.yaml へ入っていて写しに出ていなかった分（delivered_on_network など）。
