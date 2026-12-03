## 2026-12-03 Integrity 1.3 発効（2026-12-05 00:00 UTC）

- **何を**: `INTEGRITY_1_3_RELEASE` を `{ effectiveAtUtc: "2026-12-05T00:00:00.000Z", version: "2026-12-05.1" }` にセット。hold 専用だった試験を発効の両側を固定する試験に書き換え。`docs/observatory-blind-verification.md` と `gen-rules-text` 出力（openapi / llms 等）を揃えた。
- **なぜ**: オーナー承認（12/03 16:38 JST「動かして」）。盲検専用財布と本番 env（`BLIND_PURCHASES_ENABLED=true`、`HIDDEN_SAMPLE_SHARE=0.1`、鍵は Vercel にのみ）が 12/03 に入った。
- **影響**: 2026-12-05 00:00 UTC 以降、規則版 `2026-12-05.1`・Integrity 1.3 の文・方法論 §7・購入の日付門・日次刻印の blind 投影が本番で有効。それより前は env が揃っていても日付門で盲検購入は始まらない。盲検財布の Base USDC 残高は約 2 USDC。足りなくなったら既存の財布から補充する（番地は書かない）。
- **試験で消した hold 専用の意味**: `production hold: INTEGRITY_1_3_RELEASE is null` は発効後もう意味がないため `production release` に置換。`hold: canonicalDayPayload on 2026-12-20 keeps raw payer bytes` は本番スケジュール下では盲検行が projection されるので、`release: … omits blind row` に置換（同日の SAMPLE 試験は別枠で残す）。