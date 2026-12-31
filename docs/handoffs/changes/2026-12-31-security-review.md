## 2026-12-31 外監査（security-1231）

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
| GET check / MCP check_x402_seller | 目録の pay_to | 照合は目録側 | `tests/payto-flags.test.ts` の buildDecision。`tests/first-use-answers-1229.test.ts` の `out.recommendation === "BLOCK"` |
| POST check/batch | 各 URL の目録 | 照合は目録側。batch は各 URL の `buildDecision` | `tests/payto-flags.test.ts` の buildDecision。`withPayToSanctionsBlock` を外すと `hit.recommendation` が落ちる |
| GET /decision | なし | buildDecision | `tests/payto-flags.test.ts` の buildDecision |
| POST presign compareAccepts | accepts[].payTo | compareAccepts | `tests/payto-flags.test.ts` の uncatalogued と、2件のうち2件目だけ SDN |
| POST presign handlePresign | challenge accepts | presignRecommendation が応答を BLOCK に上げる | `tests/check-named-network-1230.pg.test.ts` の `/other-warn` に SDN の payTo を渡した応答が `BLOCK`。この行を外すと `WARN` のまま残り、試験が落ちる |
| safe_pay_plan / find | 目録の pay_to | find は判定の BLOCK で除外 | `tests/first-use-answers-1229.test.ts` の `BLOCK` と `do_not_pay` |
| SDK payOrRefuse / before-payment | 402 payTo | /decision が BLOCK のとき署名しない | `tests/payto-flags.test.ts` の payOrRefuse。`signs.n` が 0 |
| 画面 before-pay / approval | 判定文 | buildDecision | `tests/first-use-answers-1229.test.ts` |
| paid/check・wallet/before | 掲載 | buildDecision | `tests/payto-flags.test.ts` の buildDecision |
### 全件の試験で見つけて直した物（12/31 17:20）

- `pay_to_on_public_sanctions_list` が `blockReasonCodes` と層の表（`src/lib/answer/layers.ts`）に無く、判定の一貫性の検査 I1 に落ちていた。試験の環境では check が 503、本番の設定では記録を残して層を下げる動き。両方に足し、`tests/check-named-network-1230.pg.test.ts` が 200 の BLOCK と止めた理由を見る。
- 版 2026-12-31.1 の発効は 2026-12-31T08:30Z。本番に出るまでの間に発行した領収書は、その時に動いていた版 2026-12-30.2 を署名の中に持つ。BLOCK そのものは時刻で待たない（掲載中の受取先との一致は 12/31 の時点で 0 件）。
- `tests/decision-neutrality.test.ts` は、判定を書き換えてよい所を制裁の1か所に限り、その呼び方と「印が無ければ同じ物を返す」事を見る。
- ホームの短い理由の表にもこの語の1文を足した（`src/lib/home/short-reason.ts`）。

presign は、402 の受取先のどれか1つが一覧に在れば、判定・理由・summary・next_action を `withSanctionedOffer` の1か所でそろえる。払える offer が並んでいても、文も次の一手も「払わない」だけを言う（試験: payto-flags・check-named-network-1230.pg の mixed）。
