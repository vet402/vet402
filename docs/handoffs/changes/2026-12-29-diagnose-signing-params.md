## 2026-12-29 診断: 署名に要る欄の検査 signing_params を足した（issue 439 の part 1）

- `/api/v1/diagnose` に check `signing_params`（pass / warn）。EVM の `exact` で EIP-3009 の提示に、使える `maxTimeoutSeconds`（桁あふれしない正の整数）・`extra.name`・`extra.version`（空でない文字列）があるかを見る。v1 の提示も同じ欄を見る。
- `extra.assetTransferMethod` が permit2・erc7710・transaction-proof の提示・`upto`・Solana だけの 402 は `not_checked` に入る。名前と版が契約の値と合うかは見ない（文にもそう書いた）。
- 欄が欠けると ALLOW は WARN になる（ほかの warn と同じ決まり）。BLOCK の理由にはしない。買わない資産（Polygon の USDC・JPYC）だけの 402 は WARN のまま。
- `recommended_accept` の選び方は変えない。選ばれた提示に不足がある時は `accept_note` で言う。
- 承認払い・safePay が読む `challengeAcceptsForPay` は変えていない。
- 根拠: 公式のクライアントを試験の中で動かし、USDC の契約で通る署名を作れる時だけ pass になることを照合（tests/diagnose-signing-params.test.ts）。
