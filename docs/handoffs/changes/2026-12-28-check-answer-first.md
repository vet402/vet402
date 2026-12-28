## 2026-12-28 check と decision の答えの先頭に、払うか・止めるか・次の1手の要約を置く

- **何を**: `GET /api/v1/check` と `GET /api/v1/decision?url=` の 200 の先頭に `summary`（MCP `check_x402_seller` と同じ関数 `src/lib/answer-summary/before-pay.ts`）と `already_paid` を足した。ほかの欄は名前・値・順とも同じ。400・503・毎分の 429・鍵の月の枠の 429 には「調べていない」と言う `summary`（`not-checked.ts`）を足した。`https://vet402.com/https://…` の文字の答えにも同じ「もう払った人」の1行（`already-paid.ts`）が出る。
- **なぜ**: 初めて読む AI が、答えの先頭だけで正しく動けるようにするため。
- **影響**: この口は 402 の受取先・資産・額を読まない。だから ALLOW でも `do` は `compare_first` で、`next` が「402 が verified_terms と合う時だけ払う」と言う。`pay` は条件を渡せる MCP だけ。
- **記録なしは `ask_user`**: `not_in_catalog`・判定 null・名指しの網に掲載なしは、`do: ask_user`。文は `NO_RECORD_STEP`（`src/lib/decision/verdict-next-step.ts`）の 1 つで、`summary.next`・`next_action`（前は null）・先頭 URL の文字・`/index.md`・llms.txt・check-a-seller・openapi が同じ。BLOCK・受取先の印は記録なしより先に見る。掲載があって一度も買っていない URL は判定が WARN なので `compare_first` のまま。
- **受取先の印（`pay_to_flags`）**: どの判定でも、`next_action` と先頭 URL の文字は `PAY_TO_FLAG_STEP`（払わない）。`recommendation` は変えない。
- **網の名前**: 要約は `canonicalNetworkId` で網を読む（受け付ける綴りの全部が同じ答え）。名指しの網か記録の網が Hedera・XRPL なら、`summary` も `next_action` も「止めて人へ」。
- **残り（ホーム）**: `src/components/site/home/PasteCheck.tsx` は判定だけを見て次の手を出すので、受取先の印を見ていない。
- **残り**: `public/.well-known/agent-skills/…/SKILL.md` は vet402-plugin リポと同じバイトに固定してあるので前の文のまま。両方を一緒に直す。
- **短い openapi**: 29,000 字以下にした（`CallWith` を 1 か所に置き、decision の引数の説明と答えの一番上の説明を省いた）。
- **足していない所**: 1日の無料枠の 402 / 429（`keyless_daily_limit`）は、本文が PAYMENT-REQUIRED と同じ支払いの条件で、`tests/keyless-daily-limit-count.test.ts` が 1 字も変えない事を見ている。有料の check（`/api/v1/paid/check`）、presign、batch にも `summary` は足していない（`next_action` を返す所では、記録なしの時だけ null が上の文に変わる）。
- **見張り**: `tests/check-answer-first-1228.test.ts` が、判定 × 理由の全部 × 記録で `summary` と `recommendation`・`next_action`・`reason_codes` の食い違いを見る。`next_action` に新しい文を足すと、この試験の `actionOf` が「知らない文」で落ちるので、要約との一致を確かめてから足す。
