# 払う側の「後」: 財布ごとの月の受け取り記録と、1件の返金の根拠（2026-12-08）

決定: 執行部 decisions/2026-12.md 12/08 14:32（縦＝前・最中・後）、approval-queue H-VERTICAL の A。
土台: `POST /api/v1/after-pay`（src/lib/after-pay・deafe81c〜53c9dffa）。応答は変えない。新しい口を2つ足す。

| 口 | 返す物 |
|---|---|
| `GET /api/v1/after-pay/wallet?wallet=&month=YYYY-MM[&network=][&limit=]` | `wallet_month.v1`: その財布から出た、vet402 の索引にある支払いの月の一覧と内訳（届いた／届いていない／判定不能） |
| `POST /api/v1/after-pay/refund-basis`（after-pay と同じ本文） | `refund_basis.v1`: 1件の tx・払い先・URL・その払いの判定・証拠の場所・売り手へ送れる英語 |

## 実装前に確かめた前提（最も怪しかったもの）

「vet402 の記録から、ある財布の払いを月ごとに tx つきで引ける」は**半分だけ真**（コードで確認）。

- 生行 `settlements` は直近 `RAW_RETENTION_DAYS`（既定 30）日だけ残り、古い日は `settlement_daily` に畳まれて tx が消える。集約も `DAILY_RETENTION_DAYS`（既定 400。2026-12-26 までは 45）日で消える（src/lib/settlements/rollup.ts）。
- 索引に入るのは「掲載が宣言した payTo への送金」「vet402 自身の購入」「POST /payments/x402 で所有証明された行」だけ。財布の全部の支払いではない。
- だから応答に `coverage` を必ず付け、tx つきで出せる日・件数だけ出せる日・もう持っていない日を分けて書く。過去の月の完全な台帳が要る払う側は、毎月この応答を自分で保存する（vet402 が長期保存を約束しない。保存期間を延ばすのは継続支出なので別の判断）。

## 判断と理由

1. **財布の持ち主かを確かめない（鍵なし・署名なし）**。返すのは公開のチェーンの事実（tx・送り元・受取先・額）と、vet402 がすでに公開している掲載と自社購入の記録だけ。どれも explorer と `/api/v1/resolve?q=<tx>` で誰でも引ける。持ち主の証明（署名）を要求しても、他人が引ける情報は変わらず、払う側の手間だけが増える。
   - 守る線: いま盲検中の vet402 の財布は `settlementPayerPublic` で外す（/resolve と同じ規則）。自社購入の判定は `publicPurchaseVisible` の行だけ読む。payment_payload・challenge_402・生の応答本文は読まない。
   - 将来、非公開の情報（払う側が申告した「届かなかった」など）を足すときは、その時に財布の署名を要求する。今回は足さない。
2. **月は UTC の暦月**。`[YYYY-MM-01T00:00Z, 翌月1日T00:00Z)`、時刻は `coalesce(block_time, observed_at)`（rollup・census と同じ）。未来の月は 400。
3. **1件ごとの「届いたか」は、vet402 自身がその払いの応答を見たときだけ言う**。
   - `delivered` / `not_delivered`: その tx が vet402 自身の購入（x402_l1_purchases の settled 行）で、`deliveryOutcomeOf` が delivered / no_body_observed のとき。
   - `undetermined`（判定不能）: それ以外の全部。他人の財布の払いは vet402 が応答を見ていないので、必ずここに入る。202・3xx・決済後の 4xx・HTTP の記録なしの自社購入もここ。
   - 掲載への vet402 の購入の記録（直近30日）は `listing_record` として別欄に置く。これはその払いの判定ではない。`not_delivering` でも、その払いを「届かなかった」とは書かない。
4. **返金の根拠に入れる物**: tx・網・送り元・受取先・額・資産・ブロック・explorer の URL／払った URL と method・受取先の照合（after-pay の payee）／その払いの判定と理由・観測時刻／掲載の記録の状態と件数／証拠の場所（explorer・delivery の記録 URL・自社購入なら `/api/v1/receipts/{purchase_id}`）／根拠の語（grounds）／英語の文。
5. **売り手を誤って非難しない書き方**: 判定不能の行の文は「vet402 はこの払いが届いたかを言えない。払った人が受け取った応答を見ていない」と書き、Request（返金のお願い）は after-pay と同じ条件（受取先の不一致、または vet402 自身の記録）でしか立てない。自社購入の `not_delivered` も「その時点でそう見えた観測」と書き、売り手が届けないとは書かない。
6. **件数の上限**: 1回で読む行は 2,000 行まで。越えたら `truncated: true` を返し、件数・内訳・合計はその 2,000 行だけ。月の全件数は数えない（払いの多い財布で count が本番 2.1 秒・12/08 EXPLAIN）。`network` で絞れる。
7. **索引に乗る形で読む**（12/08 確認役の指摘）: `payer_id` は値の並び（`IN ($1, …)`）、月は `block_time` の範囲（NULL の行だけ `observed_at`）で書き、payer_id ごとに (payer_id, block_time) の索引を読んで LIMIT する。盲検の財布かは財布ごとに1回だけ引く（/resolve の settlementPayerPublic と同じ一致）。
8. **202 の後に結果を取りに行って届いた自社購入は「届いた」**: `asyncResultDeliveredPredicate`（規則 2026-12-08.2 の発効後の印だけ）を読み、`isDelivered` に渡す。
9. **`source`（どの経路で索引に入ったか）は返さない**: /resolve も出さず、`payments_api` だとその財布が vet402 の鍵の客だと分かるため。

## やらないこと

返金の実行・売り手への送信（根拠を返すだけ）／保存期間の延長（継続支出）／MCP の道具（範囲外・次の段）／③ の証明（刻印・証明 API・検証 CLI）と 202 の公開／after-pay の応答の変更／SDK の版上げ。

## 本番の索引（DDL はオーナー承認待ち・作っていない）

既存の索引では2本の問い合わせが全件読みになる（12/08 本番 EXPLAIN・読み取り専用）。コードは索引を足せばそのまま乗る形にしてある。

| 問い合わせ | 今（索引なし・本番） | 足す索引 | 足した場合（手元・本番と同じ行数） |
|---|---|---|---|
| 件数だけの日（settlement_daily） | Parallel Seq Scan・約 9.2 万行を捨てて 39〜128 ms | `CREATE INDEX CONCURRENTLY settlement_daily_payer_day_idx ON settlement_daily (payer_id, day);` | Bitmap Index Scan・0.07 ms（索引なしは手元 13.9 ms） |
| 盲検の財布か（x402_l1_purchases） | Seq Scan・29,262 行を捨てて 12〜25 ms | `CREATE INDEX CONCURRENTLY x402_l1_purchases_blind_payer_idx ON x402_l1_purchases (lower(payer), blind_until) WHERE blind_until IS NOT NULL;` | Index Scan・0.03 ms（索引なしは手元 2.3 ms） |

足すときは schema.ts にも同じ定義を書く（書かないと `drizzle-kit push` が消す）。

