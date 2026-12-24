## 2026-12-25 Protect の橋の信用確認の答えを、凍結した契約に合わせる

- `/.well-known/vet402-trust-keys.json` の各鍵に `keyId`（= kid）と `publicKey`（0x + 生の 32 byte の hex）を足した。JWK の欄はそのまま。`vet402-keys.json` は変えていない。
- `src/lib/protect/trust-sign.ts` は、`signature` だけを除いた本文の JCS に署名する。`keyId` も署名の対象に入る。前は `keyId` を除いて署名していたので、契約どおりの読み手は全部拒否した。
- 読み手は Protect だけ（Bearer の鍵が要る入口）で、Protect はまだ本番で動いていない。
- 判定の計算・課金・ほかの署名は変えていない。
- 試験: `tests/protect-bridge-trust-contract.test.ts`（契約どおりの読み手）。直す前のコードで落ちることを確かめた。
