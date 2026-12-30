## 2026-12-30 別の網の掲載の判定を読めなかった時も、その網の条件を出さない
- **何を**: 網の指定が無い問いで、最後に買った網がこの掲載の網でない時、その網の同じ URL の掲載を読む。その読みが落ちた時を「掲載が無い」と分け（`TwinVerdict` の `UNREAD`）、`verified_terms` は答えの掲載の網の物か null にし、`other_network_delivery.note` に「could not read its verdict」と書く。check・batch・MCP・`/decision`・presign で同じ。日次の判定には note の欄が無く、変わるのは `verified_terms` だけ。
- presign は、`check?network=` も `same_resource_listings` も読めなかった網の offer を合うと言わず、summary と next_action に同じ文を足す。後から読めた時は、note もその判定に直す。
- `same_resource_listings` に載せる 5 件より後ろの掲載も、最後に買った網の物なら判定する。`/decision` は別名の resource_id で聞かれても正規の id で他の掲載を引く。
- 承認の頁の回数と日付に網を書いた（回数は全部の網の合計）。
- **なぜ**: 読めなかった事と、掲載が無い事は別。分からない時は人に聞く側に倒す。
- **影響**: 掲載ごとの判定の語・規則の版・価格・決済は変えていない。presign は、読めなかった網の offer だけの時、`recommendation` が ALLOW から WARN になる。読めた時の答えは、上の 2 つ（5 件より後ろ・別名）と承認の頁のほかは同じ。
