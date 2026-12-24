## 2026-12-25 上限で止まった支払いに、承認リンクを返す（手元の MCP 0.4.0・SDK 0.14.0）

- 規則ファイルのある人だけ。`pay_if_trusted` と `safe_pay` が額・回数の上限で断った時、公開 MCP の `request_payment_approval` を呼び、ブラウザで承認するリンクを答えに載せる。道具は署名しない。
- 送るのは url・method・network・max_amount_usd の4つ。本文・見出し・財布のアドレス・規則は送らない。`retrieval_token` は1回だけ返し、台帳に書かない。
- 頼む前に、台帳へ `approval_hold` の行（額 0・25分）を書く。同じ要求は、どちらの道具から来ても `approval_pending` で同じリンクを返す。明確な断りと接続前の失敗では行を消し、返事が遅れた時は残す（作られたかもしれないため、頼み直さない）。
- `allow_repeat_payment` でも保留は越えない。前の支払いが「払って届かなかった」時は、`allow_repeat_payment` を付けて上限の拒否まで進んだ場合だけリンクを出す（払うかは人が決める）。付けない同じ要求は `previous_payment_settled` で、リンクは出ない。
- 止める時: `VET402_APPROVAL_LINK=off`。
- 試験: `packages/mcp-server/test/approval-link*.test.mjs`。わざと壊す4種は `node test/approval-link-mutations.mjs`（置き換えが当たらない変異は失敗になる）。
- 残り: 承認の後に `payment_header` を受け取る道具は手元の MCP に無い。答えは公開 MCP の `get_payment_approval` を案内する。
