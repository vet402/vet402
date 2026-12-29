## 2026-12-29 よく呼ばれる未購入の出品を先に買う（popular-listings-2612）

- Coinbase の公開の検索を8つの用途で引き、30日の呼び出しの多い順に4件ずつ見た時、Base の購入がまだ無かった出品のうち14件を `src/lib/observatory/pinned-purchases.ts` に予約した。image-gen-premium は `Prefer` ヘッダーが要るので外した。
- 1口1件・2027-01-05 まで。候補の先頭に置き、Base で買う。予算・売り手の上限・署名・受取先の照合は通常の購入と同じ。
- `src/lib/observatory/l1-runner.ts`: network を書かない Base の予約は、別のチェーンの枠の印を持ち越さない。
- 試験: `tests/pinned-purchases.test.ts`、`tests/l1-pinned-base-lane.pg.test.ts`、`tests/l1-pinned-purchase.pg.test.ts`。
