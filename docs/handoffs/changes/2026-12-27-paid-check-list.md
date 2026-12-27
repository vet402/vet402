## 2026-12-27 paid/check に呼び手のブロック名簿

GET /api/v1/paid/check の Base（x402）支払いで、Authorization の Bearer 鍵が有効なとき GET /api/v1/check と同じ名簿を当てる。MPP は Authorization を支払いが使うため変更なし。公開文・429 案内に paid/check で鍵付き x402 を足した。

芯の表がある経路は従来どおり名簿不可時に `charged: false` と払い済み再送の `already_paid` を付ける。芯の表が無い旧経路だけ、名簿不可の 503 は支払い行を読めないため `charged: "unknown"`（`already_paid` なし）とし、プロセス内の払い済み記憶は持たない。settle の前後は main と同じ。