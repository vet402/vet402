## 2026-12-27 受領証の content_type_match の説明を実装に合わせた

- **何を**: /docs/receipts と openapi の `content_type_match` の説明を「支払い後の応答の Content-Type に json が含まれるか。掲載との比較ではない。null は計算していない」に直した。試験を1つ足した。
- **なぜ**: 頁は「掲載と合ったか」と書いていたが、コードは `contentType.includes("json")` で、掲載の宣言は見ていない。利用者がこの欄で不一致を採点しようとしていた。
- **影響**: 受領証の値・署名・台帳は変わらない。変わるのは説明だけ。
