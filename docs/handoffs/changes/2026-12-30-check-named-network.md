## 2026-12-30 網か出品の id を指定した確認で、別の網の購入を「合うべき条件」に出さない

- **何を**: `network`（別名・CAIP-2）か `endpoint` を指定した問いの `verified_terms`・最後の値段・受取先・次の一手を、その網の購入だけにした。別の網の配達は `other_network_delivery`（網・日付・記録の頁・文）に分ける。対象は check・check/batch・decision・check/presign・MCP check_x402_seller・記録の頁と .md。
- 聞かれた網の最後の配達が30日より古い時は、条件を null にして日付だけ言う（鮮度は別の網の配達の物なので）。最新の配達が聞かれた網の物なら、古くても今まで通り出す。
- クエリ付き URL の引き方（`pickListingForQueryUrl`）が網で絞っていなかったので、クエリの有無で答えが変わっていた。同じにした。
- presign: 網を指定したら、別の網の offer が合っても ALLOW にしない。指定が無くても、買った事のある網の offer はその網の条件と比べ、払ってよい offer の番号を先頭で言う。
- find: `pay_network`・`pay_asset` を指定した時、その網と資産で届いた行を先に並べる。行に `last_delivered_network`、`check.newest_delivery_network` を足した（有料の find の形は変えない）。
- **なぜ**: 1つの 402 が2つの網を出し、片方の出品の行にもう片方の網の購入が付いている。判定は別の網の配達も証拠に数える（規則 2026-12-25.1。変えていない）が、答えの層が網を当てずに最新の1件を条件として出していた。
- **影響**: 本番で、最新の配達が出品と別の網の出品は 1,434 件（2026-12-30）。網の指定の無い check の判定は変えない。条件が変わるのは、最後に買った網の掲載が WARN・BLOCK の URL だけ（2026-12-30 の本番で 1 件）。
- 指定の無い presign も、offer をその網の条件と比べる。その網の掲載が ALLOW でない時と、受取先に制裁の印がある時は「合う」と言わない。
- 指定の無い presign で、offer の網の同じ URL の掲載が BLOCK の時は、`accepts[].recommendation: "BLOCK"` を付け、`summary` と `next_action` が「vet402 answers BLOCK for this URL on Celo. Do not pay that offer.」と言う（offer が複数なら番号で言う）。違う所の語（額・受取先）は `reason_codes` に残し、違う所が無ければその網の判定の BLOCK の理由（例 `l0_fail`）を入れる。
- 最後に買った網が、答えの掲載と別の網で、その網の同じ URL の掲載が WARN・BLOCK の時は、網の指定が無くても、その網の条件を「合うべき条件」に出さない。`verified_terms` は答えの掲載の網の物（無ければ null）、最後の配達は `other_network_delivery` に分け、その網の判定を文で言う。判定の語（`recommendation`）は変えない。対象は check・check/batch・decision・日次の判定・MCP・`vet402.com/<URL>` の文字の答え。presign はその網の offer を「合う」と言わない。
- find: `pay_network` の網に同じ URL の別の掲載があれば、行の判定とその掲載の判定の厳しい方を出す。
- `/api/v1/resolve?network=` は、その網に掲載が無くても別の網の掲載があれば `resource` に返し、`network_unmatched: true` を付ける。続けて聞く decision が `network_unmatched` と答えるので、SDK 0.16.0 の `vet402BeforePay({ network, onLookupError: "refuse" })` が止まる。0.15.0 の `vet402BeforePay` は網を送らないので、この口では止められない。
- 聞いた網の配達が 30 日より古い店は、SDK の `payOrRefuse` で price_unverified の拒否に変わる。

### 規則 2026-12-30.2（発効 2026-12-30T01:00:00Z = JST 10:00）

網を名指しした問いで、その網の配達が 30 日の中に無く、最後の配達が別の網の物だった時、ALLOW を WARN にして `network_not_delivered` を付ける。`listing_recommendation` に記録の判定を残す。

- 下げるのは答えを組み立てる所（`answer-summary/network-cap.ts`）。効くかどうかは、答えの `scoredAt` で決まる（`rules_version` と同じ時刻）。旗は無い。
- 網ごとの購入を読めなかった答えには効かせない。文は「could not read its purchases on Celo」だけで、「届いた購入が無い」とは言わない。
- 効かない問い: 網を名指ししない問い、出品の id だけの問い、`allow_without_l1=true` の decision、記録の頁、`pay_network` の無い find（無料・有料とも）。上がる変化は無い。
- find は `pay_network` の網で判定し、その網で届いた行 → 頼んだ入力を取る行 → ALLOW・WARN の順に並べる。`pay_network` の無い find は ai-answers-10 の並びのまま（ALLOW・WARN の中で、頼んだ入力を取る行が先）。
- WARN になった答えにも、渡した offer の食い違い（`offer_mismatch`・`offer_not_checked`）を足す。
- 新しい理由の語を足す時は、`packages/sdk/src/before-payment.ts` と `packages/middleware/src/facilitator.ts` の `NOT_A_BLOCK_REASON`（src と dist）にも足す。
- 2026-12-30 に本番の公開の口で、候補 100 件を自分の網の名前で聞いた: ALLOW は 66 件（ホスト 30）で、発効の後は WARN になる。残りは BLOCK 31、WARN 3。
