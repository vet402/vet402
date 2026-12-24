## 2026-12-24 手元の MCP の2つの支払い道具が、同じ台帳と同じ上限の設定を使う

- **何を**: `pay_if_trusted` と `safe_pay` が `~/.vet402/spend` の台帳を共有する。持ち主が `~/.vet402/spend-rules.json` を置くと、24時間の合計などの上限を両方の道具に掛ける。
- **設定の無い人**: 支払いの可否は変わらない。増えるのは記録と、同じ要求が未決着の間の止めだけ。台帳が使えない時は払い、`spend_ledger_unreadable` などを結果に出す。ただし、台帳に規則を使った跡（`"rulesSeen": true`）があれば署名しない。
- **止め方**: `VET402_SPEND_RULES=off`、`VET402_SPEND_DIR=off`。`0`・`false`・`none` は解除にならず、署名しない。
- **同梱の SDK**: MCP は `vendor/vet402-sdk-0.13.0-ledger.tgz`（公開前の SDK）を使う。サイト本体の `vendor/vet402-sdk-0.13.0.tgz` は公開済みの物のまま。SDK 0.14.0 を出す PR で置き換える。
