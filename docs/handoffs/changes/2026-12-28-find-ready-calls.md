## 2026-12-28 検索の答え1つで、売り手への要求を組み立てられる

- **何を**: GET /api/v1/find と MCP find_x402_sellers の `call_with` を、売り手の宣言（x402_endpoints の declared_schema と declared_input）から作る。`source: seller_declared`、`ready`、`content_type`、`declared`（必須の名前・型・説明・見本）を足した。check（REST と MCP）にも同じ関数で `call_with` を1欄足した。判定と文は変えていない。ほかに `delivered_by_network`・`words_not_used`・`no_match`（0件の理由と近い用途）・400 の `did_you_mean`、call なしの `max_usd`＋`pay_network`。GET /api/v1/find の `rule` は1文になり、全文は `explain=1`（有料の検索は全文のまま）。
- **なぜ**: 20問の答え 42 行のうち、呼び方が分かる行が 0 だった。宣言から作ったクエリは、購入で実際に送った物と 717/728 件で一致した（直近30日、ハッシュ照合）。
- **順位**: 同じ合い方の中で、道の区切りが仕事の語だけでできた出品を先にする（/weather が /energy-weather より上）。配達の件数より前に見る。逆向きの用途（speech to text を text to speech と読む）は外し、用途が読めない2〜5語は句そのもので探す。
- **影響**: `max_usd` だけの要求は、前は 400 missing_call、今は pay_network があれば受ける。売り手の説明は語の切れ目で切り … を付ける。MCP の答えが 7,000 バイトを超える時は、下の順位の行から `call_with` を外してから行を落とす。check 1件ごとに DB の読みが1回増える。
- **check との一致**: 上位の候補（limit の数。ALLOW でない物があれば予備3件を足す）を check と同じ関数（resolveForRoute → decide → 手動の名簿、src/lib/find/find-checks.ts）に通す。BLOCK は `alternatives`（MCP は `sellers` と `untested`）に出さず `excluded_block` で数える。WARN は ALLOW の後ろ。各行に `check`（recommendation・reason_codes・checked_at）。代表の出品が BLOCK なら順位を付け直し、同じ URL の別の method・網の健全な出品を出す。読むのは最大3回。判定が読めない時は 503。有料の検索とホームの最初の答えも同じ関数を通る。check には行の `call_with.method` と `network` を渡す（url だけだと別の出品の判定になり得る）。
- **応答時間**: 判定が 5 分のキャッシュに無い時、6 件で SQL 約 100 本・直列は約 8〜9 段（判定がキャッシュにあれば約 2 段）。本番の SQL は中央値 0.2ms・最大約 22ms（EXPLAIN ANALYZE）。本番での実際の p50 は未測定で、デプロイ後に測る。
- **ready の決まり**: 必須がそろったと宣言から確かに言える時だけ true。値が無い・URL に穴がある（`:id`・`{id}`・空のクエリ）・GET なのに必須が本文側・見本が選択肢に無い・必須の書き方が読めない（allOf など）は false で、足りない名前か「分からない」を reason に返す。URL に入っている見本の値は `value_in_url` で名指しする。tests/find-ready-property-1228.test.ts が乱数の宣言 60,000 件で確かめる。
- **Protect の加味**: check と検索は src/lib/decision/check-protect.ts の同じ関数を通る（`PROTECT_RANKING_BLEND_ENABLED` が入っても食い違わない）。
- **同時の要求**: 同じ出品を判定している途中の読みは1回にまとめる（終われば消す。失敗した読みは使い回さず1回だけ読み直す）。判定の読みは全部で10秒まで。切れたら 503 `reason: check_unreadable` で、候補は出さない（有料の検索は課金しない）。
- **数え方**: 判定したが件数の上限で載らなかった物は `checked_not_shown`（allow・warn・no_verdict）。
- **ホームの一覧**: 各仕事の1位を同じ判定に通し、BLOCK なら次の売り手で付け直す。キャッシュの作り直しの中だけで読む。
- **残り**: 本文の見本の値は購入時の 402（challenge_402・内部専用）にしか無いので、POST は必須の一覧だけになることが多い。同じ URL でも別の網の行は別の宣言を持つことがあり、答えは live の 402 に従うよう書いた。
- **SQL の本数と詰まる条件**: 判定がキャッシュ（5分）に無い時、1件の判定に約18本かかる。先に limit の数だけ判定し、全部 ALLOW ならそこで終わるので、3件の検索は多くが54本（予備まで毎回読む形では108本）。下の20の仕事の合計は limit=3 で1,258→851本、limit=10 で2,004→1,984本（返る行・順番・判定は同じ）。接続は本番のコードで10本、判定の読みは全部で10秒まで、同じ出品の同時の読みは1回にまとめる。詰まるのは、キャッシュに無い別々の仕事の検索が limit=10 で同時に重なる時で、10秒を超えると 503 `check_unreadable` になる（有料の検索は課金しない）。1件の中の読みを db.batch でまとめる変更は、check・decision と共通の読み手（resolveForRoute・decide）を変えるので、ここではしていない。デプロイ後に p95 と `check_unreadable` の数を見る。
- **測る時の20の仕事**: web search, weather forecast, translate text, crypto price, send email, scrape a web page, company information, generate an image, stock price, news headlines, flight search, geocode an address, summarize a pdf, twitter posts, domain whois, exchange rate, speech to text, token holders, sports scores, validate an email address。
