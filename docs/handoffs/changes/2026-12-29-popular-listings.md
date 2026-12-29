## 2026-12-29 よく呼ばれる未購入の出品を先に買う（popular-listings-2612）

- Coinbase の公開の検索を8つの用途で引き、30日の呼び出しの多い順に4件ずつ見た時、Base の購入がまだ無かった15件を `src/lib/observatory/pinned-purchases.ts` に予約した。
- 1口1件・2027-01-05 まで。変わるのは候補の並びだけで、予算・売り手の上限・署名・受取先の照合は通常の購入と同じ。
- 試験: `tests/pinned-purchases.test.ts`（15件・1件ずつ・窓の内と外）、`tests/l1-pinned-purchase.pg.test.ts`。
