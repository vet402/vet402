## 2026-12-25 別チェーンの掲載に記録された購入

## 何が変わるか

- 判定（`includeSiblingPurchases`）で、同じ `resource_id` の**別 network の掲載**に記録されていても、購入行の `network` と `pay_to` が**この掲載**と一致し届いた行を L1 に数える。
- 同 network の兄弟・例クエリ・L0 の読み方は変えない。
- 記録ページでこの掲載の購入表が空で、判定の購入根拠が別掲載を指すとき、在りかを示す文とリンクを出す。

## 版

- `2026-12-25.1`（発効 `2026-12-25T11:00:00.000Z`）
- 静的な面も同じ枝で 2026-12-25.1 に作り直した。読み方は時刻で切り替えず、デプロイで変わる。

## 試験

- `tests/decision-xnet-purchases.pg.test.ts`（設計表）
- `tests/record-page-cross-network-message.test.ts`