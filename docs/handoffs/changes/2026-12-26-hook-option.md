## 2026-12-26 署名前フックが選んだ支払い方の行を見る

- **何を**: `vet402BeforePaymentHook` が presign の答えから、scheme・network・asset・amount・payTo で選んだ accept の行だけを見る。行が見つからず他の行に判定があるときは `selected_option_not_checked` で止める。`/connect#celo` と SDK の README・CHANGELOG（Unreleased）の説明を合わせる。
- **なぜ**: 同じ payTo で複数チェーンがあるとき、先頭の行だけを見ると正しい支払いが止まったり、未確認の支払いが通ったりしていた。
- **マージの条件**: `packages/sdk` の `before-payment` 試験と `scripts/test-mutations-hook-option.mjs` が緑。サーバー側の presign ハンドラは触っていない。