# /corrections 記帳案: D2 S4（層の表示と l0_fail の文）

作成 2026-12-10。**まだ CORRECTIONS 配列（src/app/corrections/page.tsx）には入れていない。**
出す日に、下の 2 項目を CORRECTIONS 配列の先頭へ写す。そのとき:

- `date` は本番に出た日（UTC）に書き換える（下の `<SHIP-DATE>`）。
- 件数は出す日に一次データで数えて書く。数えられなければ件数の文を消す（推測の数を書かない）。
  - L1 stale の件数: 本番の check で reason_codes に l1_stale があり、l1_never_delivered・l1_paid_not_delivered・l1_latest_failed・l1_paid_not_delivered_2x_seller が無い掲載中の出品の数。
  - l0_fail の件数: 掲載中の出品のうち facts.l0.status = fail の数と、そのうち fail_reason が NULL の数。
- 判定（recommendation）と reason_codes は変わらない。rules_version は上げない。

```ts
  {
    date: "<SHIP-DATE>",
    subject: "The L1 mark on the verdict card showed old delivery evidence as a failure",
    wrong:
      "The L0, L1 and L2 marks on the verdict card (the home paste check, /check, the record page and the top of /sellers/{host}) were read from the order and the wording of reason_codes. " +
      "A listing with l1_stale as its sole L1 reason (the last delivery or the last signed attempt is older than 30 days) showed the L1 failure mark. " +
      "A listing with l1_delivered followed by l1_paid_not_delivered or l1_latest_failed showed the L1 pass mark, and one with l1_delivered followed by l1_stale showed the pass mark instead of the old evidence mark. " +
      "<COUNT SENTENCE: N listed listings carried l1_stale with no L1 failure code on the <SHIP-DATE> read.>",
    action:
      "Changed on <SHIP-DATE>. Each reason code now has one row in a table that names its layer and state, and a layer shows its heaviest state in the order fail, old evidence, not measured, pass. " +
      "l1_stale with no L1 failure code shows the old evidence mark, and any L1 failure code shows the failure mark whatever the order. " +
      "The recommendation and reason_codes did not change.",
  },
  {
    date: "<SHIP-DATE>",
    subject: "The l0_fail sentence did not say how the probe failed",
    wrong:
      "For each BLOCK from l0_fail, the reason text in /api/v1/check, /api/v1/decision, /api/v1/resources/{resource_id}/decision, the MCP tools and the verdict card said that two probes in a row returned no valid HTTP 402 payment request, whatever the recorded cause was. " +
      "A listing whose latest probe failed on price_mismatch or no_mpp_challenge read as if it had sent no 402 at all, so the seller could not tell what to change. " +
      "<COUNT SENTENCE: N listed listings had an L0 fail on the <SHIP-DATE> read, and M of them have no recorded cause.>",
    action:
      "Changed on <SHIP-DATE>. The l0_fail sentence now comes from the fail_reason the latest probe recorded and says what the next probe needs, for example an accept in the declared asset at or below the declared price for price_mismatch. " +
      "When the probe records name no cause, the sentence says so and points to the HTTP status of each probe on the record page. " +
      "The code description in the reason code table on /docs stays as it was. The recommendation and reason_codes did not change.",
  },
```

確かめ方（出す日）: 写した後に `npx tsx --test tests/corrections*.test.ts` と、英文の約束（we 不使用・セミコロンとダッシュ無し）の grep:
`grep -nE "\b(we|our|us)\b|[;–—]| - " docs/drafts/corrections-answer-s4-2026-12-10.md`（ts のブロックだけを見る）。
