## 2026-12-29 道具を3つに絞った MCP の入口 https://vet402.com/mcp/pay

- **何を**: `find_x402_sellers`・`check_x402_seller`・`check_after_payment` だけを出す `/mcp/pay` を足した。handler は `/mcp` と同じ1つ（`src/app/api/mcp/route.ts` の `mcpEntryHandlers`）で、違いは `src/lib/mcp/entries.ts` の表だけ。答えは `structuredContent` も短い形（`src/lib/mcp/answer-text.ts` の `compactAnswer`）。`/docs/mcp` に2つの URL の道具の数と字数を、実物から測って載せた。
- **なぜ**: Claude Code・Codex・VS Code は `structuredContent` がある時、それだけを model に渡す。12/28 に text を短くしただけでは、つないだ AI の文脈は減っていなかった。
- **影響**: `/mcp` の道具・説明・答えは1字も変えていない。上限（分・日）と利用の数え方は2つの入口で1つ。`client_usage_daily` の route の名前も同じなので、どちらの入口から来たかは分けて数えない（分けるにはプライバシーポリシーの route の列挙に足す必要があり、オーナー承認の後）。
- **独立点検の後に直した物**: `/mcp/pay` の短い形に、別の網の BLOCK の出品（`same_resource_listings`）・届いた網（`delivered_by_network`・`result_unseen_30d`）・未購入の出品の説明・配達の記録（`delivery`）を足した。`more` は、REST の全文が受取先・資産・額を比べないと言う。形の壊れた答えの文は `/mcp` と1字も違わない。`docs/openapi.yaml` の `/api/mcp` から、実物に無い 403 の節を外し、CORS が開いている事を書いた。
- **公開の前に要る物**: プライバシーポリシーの2か所（利用の数・道具ごとの1行）に `/mcp/pay` の URL を足した。文は 2026-12-30 05:41 にオーナーが公開を承認した。改定日は 2026-12-30。
- **2026-12-30 answer-links の取り込み**: テキストの衝突は無かったが、短い形に増えた欄（`listed_terms`・`note`・`fewer_than_limit`・`truncated_fields`）が `COMPACT_FIELDS` に無く、`/mcp/pay` は、その欄が出る答えを返せなかった。4つを足し、`/mcp/pay` の instructions の順番も `/mcp` と同じ（先に 402 を取り、条件を渡して確かめる）にした。短い形に最上位の欄を足す時は `COMPACT_FIELDS` にも足す。
- **openapi の削った所**: 配る yaml を 748,000 字に収めるため、`/api/mcp`・`/api/mcp/pay`・`/api/mcp/server-card` の説明から、summary・responses・outputSchema と重なる文を外した。
- **文が名指す欄（2026-12-30 の点検）**: `/mcp/pay` は短い形だけなので、文が指す欄が落ちていると AI が次に進めない。足りない入力の名前・選べる値・`ready_with_your_values`・要約が指す `related_listings`・`payment.from` を戻した。find の `words_not_used_note` と `no_match` の文は、MCP に無い REST の欄（`match`・`query_terms`）を指していたので直した（`/mcp` の答えの文も変わる）。`tests/mcp-pay-entry-1229.test.ts` の「総ざらい」が、答えの文の中の欄の名前を拾い、同じ答えにあるかを見る。短い形か文を変えたら、場面を足して回す。
