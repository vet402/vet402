## 2026-12-27 公開するプラグイン9つの呼び出しを名前ごとに数える

- **何を**: `DISTRIBUTED_CLIENTS` に `vet402-codex`・`vet402-n8n`・`vet402-opencode`・`vet402-openclaw`・`vet402-solana-agent-kit`・`vet402-crewai`・`vet402-copilot`・`vet402-cline`・`vet402-goat` を足した。プライバシーの頁の名前の一覧にも足した（試験が一致を固定している）。
- **なぜ**: 足さないと利用の記録が `other` に混ざり、遡って分けられない。
- **影響**: 保存する列と、保存しない物（UA の生の文字列・IP・URL・鍵）は変わらない。名前は呼び手の自己申告。
