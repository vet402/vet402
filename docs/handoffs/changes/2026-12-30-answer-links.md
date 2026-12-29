## 2026-12-30 答えの頁5枚へのリンクを置き、購入が1回だけの記録の頁を sitemap から外した

- ホームのフッター（`FOOT_LINKS`）に答えの頁5枚を入れた。外したのは Connect・How verdicts work・Integrity・Paying wallets・Updates。5本ともホームの中に別のリンクが在る（試験が見る）。リンクは12本のまま、375px で1行増える。
- `/x402` の「Check an x402 seller before paying」の下に、残り4枚へのリンクを足した（check-a-seller は前から在る）。
- `/sitemap-observatory.xml` は、公開の届いた購入が2回以上ある記録の頁だけを載せる（`RECORD_SITEMAP_MIN_DELIVERIES`）。頁・頁の間のリンク・robots・noindex は変えていない。外した数は `x-vet402-thin-excluded` に出る。
- 「一度も払っていない頁を外す」では1件も外れない。前から、30日以内に届いた購入のある頁だけを載せているため。
- 数えるのは公開の行だけ。伏せた購入を足しても本文と見出しの数が変わらない事を `tests/sitemap-thin-records-1230.pg.test.ts` が見る。
- `/sitemap-reputation.xml`（0件）は robots.txt に残した。外すには robots.ts と、6本と決めている `tests/seo-technical-gaps.test.ts` を変える事になる。
