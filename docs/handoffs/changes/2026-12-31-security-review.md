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

## 2周目（presign・入口の表）

**前提（SDK）:** `vet402BeforePaymentHook` は応答の `recommendation === "BLOCK"` を先に見る。選んだ accept の `terms_match` も見るが、複数 accept で選ばれない行に SDN の payTo があるときは応答全体を BLOCK に上げる（`presignRecommendation`）。払う相手が名簿の相手になりうるなら止める。

| 入口 | 402 / payTo を呼び手が渡す | 目録外でも BLOCK | 試験 |
|------|---------------------------|------------------|------|
| GET check / MCP check_x402_seller | 目録の pay_to | 照合は目録側 | `tests/payto-flags.test.ts` buildDecision・check |
| POST check/batch | 各 URL | 同上 | `tests/block-list.pg.test.ts` |
| GET /decision | なし | buildDecision | `tests/payto-flags.test.ts` |
| POST presign compareAccepts | accepts[].payTo | compareAccepts + presignRecommendation | `tests/payto-flags.test.ts` compareAccepts |
| POST presign handlePresign | challenge accepts | 同上 | `tests/block-list.pg.test.ts`・`tests/check-named-network-1230.pg.test.ts` |
| safe_pay_plan / find | 目録の pay_to | find は判定 BLOCK で除外 | `tests/block-list.pg.test.ts` |
| SDK payOrRefuse / before-payment | 402 payTo | /decision BLOCK | `tests/payto-flags.test.ts` payOrRefuse |
| 画面 before-pay / approval | 判定文 | buildDecision | `tests/first-use-answers-1229.test.ts` |
| paid/check・wallet/before | 掲載 | buildDecision | `tests/block-list.pg.test.ts` |