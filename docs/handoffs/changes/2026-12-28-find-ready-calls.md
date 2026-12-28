## 2026-12-28 検索の答え1つで、売り手への要求を組み立てられる

- **何を**: GET /api/v1/find と MCP find_x402_sellers の `call_with` を、売り手の宣言（x402_endpoints の declared_schema と declared_input）から作る。`source: seller_declared`、`ready`、`content_type`、`declared`（必須の名前・型・説明・見本）を足した。check（REST と MCP）にも同じ関数で `call_with` を1欄足した。判定と文は変えていない。ほかに `delivered_by_network`・`words_not_used`・`no_match`（0件の理由と近い用途）・400 の `did_you_mean`、call なしの `max_usd`＋`pay_network`。GET /api/v1/find の `rule` は1文になり、全文は `explain=1`（有料の検索は全文のまま）。
- **なぜ**: 20問の答え 42 行のうち、呼び方が分かる行が 0 だった。宣言から作ったクエリは、購入で実際に送った物と 717/728 件で一致した（直近30日、ハッシュ照合）。
- **順位**: 同じ合い方の中で、道の区切りが仕事の語だけでできた出品を先にする（/weather が /energy-weather より上）。配達の件数より前に見る。逆向きの用途（speech to text を text to speech と読む）は外し、用途が読めない2〜5語は句そのもので探す。
- **影響**: `max_usd` だけの要求は、前は 400 missing_call、今は pay_network があれば受ける。売り手の説明は語の切れ目で切り … を付ける。MCP の答えが 7,000 バイトを超える時は、下の順位の行から `call_with` を外してから行を落とす。check 1件ごとに DB の読みが1回増える。
- **check との一致**: 上位の候補（limit＋予備3件）を check と同じ関数（resolveForRoute → decide → 手動の名簿、src/lib/find/find-checks.ts）に通す。BLOCK は `alternatives`（MCP は `sellers` と `untested`）に出さず `excluded_block` で数える。WARN は ALLOW の後ろ。各行に `check`（recommendation・reason_codes・checked_at）。代表の出品が BLOCK なら順位を付け直し、同じ URL の別の method・網の健全な出品を出す。読むのは最大3回。判定が読めない時は 503。有料の検索とホームの最初の答えも同じ関数を通る。check には行の `call_with.method` と `network` を渡す（url だけだと別の出品の判定になり得る）。
- **応答時間**: 判定が 5 分のキャッシュに無い時、6 件で SQL 約 100 本・直列は約 8〜9 段（判定がキャッシュにあれば約 2 段）。本番の SQL は中央値 0.2ms・最大約 22ms（EXPLAIN ANALYZE）。本番での実際の p50 は未測定で、デプロイ後に測る。
- **残り**: 本文の見本の値は購入時の 402（challenge_402・内部専用）にしか無いので、POST は必須の一覧だけになることが多い。同じ URL でも別の網の行は別の宣言を持つことがあり、答えは live の 402 に従うよう書いた。
