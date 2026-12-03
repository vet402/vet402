## 2026-12-03 外部評価の修正 項目 4（429 の原因）と項目 11（公開 GET の CORS）

- **何を**: `/sellers` 配下へのリンク先読み（`next-router-prefetch` / `_rsc`）を、通常の頁閲覧とは別の IP 枠で数えるようにした。`GET /api/v1/check` と `GET /api/v1/observatory/state` に `Access-Control-Allow-Origin: *`（資格情報なし）と `OPTIONS` 204 を付けた。
- **なぜ**: EVAL_FIX_SPEC（2026-12-03）P0 項目 4・P2 項目 11。連続閲覧で `/sellers` が 429 になった件の原因をコードで特定し、正当化できる修正だけを入れた。
- **影響**: `src/lib/sellers/page-limit.ts`、`src/lib/api/prefetch-request.ts`（新規。先読みの判定と上限 60 を `/payee`・`/agent` と共有。`page-limit.ts` ↔ `public-page-limit.ts` の循環 import による初期化前参照を避けるため切り出した。`public-page-limit.ts` の既存の名前は残した）、`src/lib/api/public-read-cors.ts`（新規）、`src/app/api/v1/check/route.ts`、`src/app/api/v1/observatory/state/route.ts`、`src/lib/api/keyless-check-route.ts`。ブランチ上の変更のみで、デプロイしていない。外から叩いた再現リクエストは 0 件。

### 項目 4: 429 の原因（コードの読み取りのみ）

| 対象 | 当たるルール | 根拠 |
|---|---|---|
| `/sellers` と `/sellers/*` | `src/proxy.ts` → `sellersRateLimitResponse`。キー `sellers-page:<IP>`、30 回 / 60 秒の固定窓（`ip_rate_limits` 表、DB 無しはメモリ）。UA・パスの区別なし | `src/proxy.ts` 41-45 行、`src/lib/sellers/page-limit.ts` |
| `_rsc` の先読み（修正前） | 同じ `sellers-page:<IP>` 枠で数えていた。`/sellers` の一覧は行ごとに `sellerPath()` の `<Link>` を持つ（`SellersViews.tsx` で 17 か所）。本番の Next は画面に入ったリンクを先読みするので、一覧をスクロールするだけで 30 回の枠を食い、次の実際のクリックが 429 になりうる | `src/components/site/sellers/SellersViews.tsx`、`next` 16.4.6 |
| `/for/agent-developers` | アプリのコードにレート制限は無い。proxy が枠を掛けるのは `/sellers`・`/payee`・`/agent` だけで、この頁は静的な文面（`FOR_TYPE_PAGES`）しか読まない。429 はアプリの外（Vercel 側の保護など）から出たと見立てる。Vercel のログは読んでいないので、どのルールかは**ログ不足で特定できない** | `src/proxy.ts`、`src/app/for/agent-developers/page.tsx` |
| `/payee/*`・`/agent/*`（参考） | 10 回 / 60 秒、先読みは別枠 60 回（11/22 から） | `src/lib/scoring/public-page-limit.ts` |

`Retry-After`: 429 を返すすべての経路で既に付いている（`ipRateLimitHeaders` は拒否時に必ず付け、`consumeIpRateLimit` は DB・メモリ・判定不能のどの経路でも `retryAfter` を返す）。変更不要。

検索ロボット: UA での特別扱いは無い。1 つの IP から 1 分に 30 回を超えて `/sellers/*` を取るクローラは 429 と `Retry-After` を受け取る（主要な検索ロボットは 429 を「間隔を空けよ」と読む）。通常のブラウザ閲覧は、修正前は先読みで枠を食われて巻き込まれうる。修正後は先読みが別枠なので、1 分に 30 頁を超えて実際に開かない限り当たらない。

修正の採否:

| 案 | 採否 | 理由 |
|---|---|---|
| `_rsc` 先読みと HTML 頁を別枠に | 採用 | 上の表のとおり、先読みが通常枠を食う経路がコードで確かめられる。`/payee`・`/agent` で 11/22 から使っている同じ判定（`isPublicScorePrefetch`）と同じ上限（60）を使う。先読みのヘッダは呼び手が付けられるので、枠を外さず別枠で数える |
| 429 に `Retry-After` | 変更不要 | 既に全経路で付いている |
| 検索ロボットの緩和 | 未採用 | UA は偽装できる。IP の逆引き確認を入れる根拠（ロボットが 429 を受けたログ）を持っていない |

### 項目 11: CORS（項目 4 の結論を見てから）

項目 4 との関係: 公開 API の枠は頁の枠と別のキー（`observatory-state:<IP>` 30 回 / 60 秒、`/api/v1/check` は鍵なしの日次枠）で、CORS を開けても呼び出しは閲覧者自身の IP で数えられる。頁閲覧と検索ロボットの枠には触れない。よって保留にせず差分を入れた。

| 区分 | ルート | 扱い |
|---|---|---|
| 対象 | `GET`/`HEAD`/`OPTIONS /api/v1/check` | `*`、資格情報なし。429・日次枠の拒否応答にも付ける（ブラウザが `Retry-After` を読めるよう `Access-Control-Expose-Headers` を付ける） |
| 対象 | `GET`/`HEAD`/`OPTIONS /api/v1/observatory/state` | 同上（429・503 にも付ける） |
| 除外 | `/api/v1/decision`（課金・鍵つき）、すべての POST、`/api/v1/site-events`、`waitlist`、`webhooks`、`watchlist`、`usage`、ダッシュボード系 | 付けない（試験で `/api/v1/decision` に付かないことを確認） |
| 候補（未適用） | `accuracy`、`stats`、`find`、`sellers`、`payment-proof`、`resources/*` などの鍵なし GET | 一覧のみ。各ルートの Cookie・鍵の扱いを確かめてから別に足す |

Cookie を使う応答に `*` を付けていない: 対象 2 ルートは Cookie を読まない（`keyless-check-route.ts`・state の route に cookie の参照なし）。`Access-Control-Allow-Credentials` は付けず、来ても消す。`Access-Control-Allow-Headers` に `authorization` を入れていないので、鍵つきの呼び出しはブラウザの別オリジンからは通らない。

### 受け入れ条件の合否

| 項目 | 条件 | 合否 | 根拠 |
|---|---|---|---|
| 4 | 原因（または特定不能）がある | 合 | `/sellers`: 上の表。`/for/agent-developers`: アプリ外、ログ不足で特定不能 |
| 4 | 対象ルール（IP・パス・UA・窓）がある | 合 | IP 単位、`/sellers` 前方一致、UA 区別なし、60 秒固定窓 |
| 4 | 検索ロボット／通常閲覧への影響見立て | 合 | 上の「検索ロボット」 |
| 4 | 修正差分または非修正の理由 | 合 | 採否の表。試験 `tests/sellers-rate-limit.test.ts` に「先読みは通常枠を食わない」「先読みも 60 回を超えたら 429 と Retry-After」を追加 |
| 4 | 外部への再現リクエスト 0 件 | 合 | コードの読み取りのみ |
| 11 | 対象・除外ルート一覧 | 合 | 上の表 |
| 11 | 対象の OPTIONS/GET に `*` が付く | 合（ブランチ上） | `tests/public-read-cors.test.ts` |
| 11 | 除外ルートに付かない | 合 | 同試験（`/api/v1/decision`） |
| 11 | Cookie を使う応答に `*` を付けない | 合 | 上の段落 |
| 11 | 項目 4 との関係が書かれている | 合 | 上の「項目 4 との関係」 |
| 4・11 | 本番での確認 | 未確認 | デプロイ承認後。`/for/agent-developers` の 429 は Vercel のログ（2026-12-03 18:30〜18:50 JST）で確かめる必要がある |

### 試験

- `npx tsc --noEmit` → exit 0
- `env -u DATABASE_URL -u POSTGRES_URL npm test` → 全段 fail 0（commit 直前に実行）
