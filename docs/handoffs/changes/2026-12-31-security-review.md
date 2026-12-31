# 2026-12-31 外監査（security-1231）

## 1. OFAC SDN 一致で recommendation を BLOCK にそろえる

- `buildDecision` で `pay_to_flags` が空でないとき `recommendation` を BLOCK、`pay_to_on_public_sanctions_list` を足す（`src/lib/decision/payto-sanctions-enforce.ts`）。
- check / MCP / presign の 402 payTo 照合（`compareAccepts`）、find は判定の BLOCK で除外、規則版 **2026-12-31.1**（`scripts/gen-rules-text.ts` 済み）。
- 本番掲載 4,361 受取先の一致は 0 件（2026-12-31 確認済み）。

## 2. Dashboard CSRF で scheme を見る

- `validateDashboardOrigin` は `requestOriginFromHeaders` と origin の `protocol`+`host` を比較。本番は https のみ。試験: `tests/dashboard-csrf-scheme-1231.test.ts`。

## 3. /tokyo の鍵の説明

- `seller-a.eth` の resolver にも同じ鍵で `x402-offer` を書ける旨を 1 文追加。

## 4. keyless daily `unavailable`

- 挙動は変えず、`gate.ts` に通す理由のコメントのみ。

## その他

- `POST /api/tokyo/reset` の rate-limit 表が読めないとき `refuse`（503）。