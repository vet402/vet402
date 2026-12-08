# 202 の結果を支払いなしで取りに行く（`/api/cron/l1-async-follow`）

売り手の一部は、支払いの後に 202 Accepted と、本文に結果の URL（`poll_url` など）を返す。vet402 はその結果を取りに行かなかったので、その行は判定で `l1_paid_result_unseen`（WARN）、公開の集計で `l1.settledResultUnseen` のまま残っていた。この cron は、その URL へ支払いなしの GET を打ち、届いたかを `raw_response_meta.asyncResult` に書く。

実装は `src/lib/observatory/async-result-follow.ts`、試験は `tests/l1-async-result-follow.test.ts`。

## 止めるスイッチ（既定は止まっている）

`runtime_flags` の `l1_async_result_follow` 行が `enabled = true` のときだけ走る。行が無い・`false`・表が無い・DB が読めないときは、1 件も GET せず、候補も読まない。

```sql
-- 入れる（オーナーの承認の後）
INSERT INTO runtime_flags (name, enabled, reason, updated_at, updated_by)
VALUES ('l1_async_result_follow', true, '<理由>', now(), '<誰>')
ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, reason = EXCLUDED.reason, updated_at = now(), updated_by = EXCLUDED.updated_by;

-- 止める
UPDATE runtime_flags SET enabled = false, reason = '<理由>', updated_at = now(), updated_by = '<誰>' WHERE name = 'l1_async_result_follow';
```

## 何をして、何をしないか

- 取りに行く先は `asyncResultUrlOf`（`delivery.ts`）が 202 の本文から返す URL だけ。https・掲載と同じホスト・認証情報なし。
- リダイレクトは同じホストの https だけを追う（3 回まで）。他のホスト・http へのリダイレクトはその先へ行かず `refused` で打ち切る。
- 購入と同じ `safeFetch`（`createSafeFetchImpl`）を通す。内部・リンクローカル・ループバックの IP と、DNS の解決先が内部の名前（rebinding）は繋ぐ前に拒否し、確かめた IP にだけ繋ぐ。ポートは 443 だけ。
- 送るヘッダーは `accept` と `user-agent` だけ。支払いヘッダー（`X-PAYMENT`・`PAYMENT-SIGNATURE`）・署名・認証・cookie は付けない。署名・支払いのモジュールを import しない。
- 名乗り: 通常の行は購入と同じ vet402 の UA、盲検の行（`blind_until` がある行）は購入と同じブラウザの UA（vet402 を名乗らない）。
- 出品が自動アクセス禁止（`x402_endpoints.automated_access_prohibited`）なら取りに行かない。
- 書くのは、その行の `raw_response_meta.asyncResult` だけ（`status = 'settled'` かつ `http_status_paid = 202` の行にだけ当たる UPDATE）。本文と URL は残さない（URL に売り手が渡したトークンが載ることがある）。
- 購入のリース `l1-purchase` は取らない。自分のリース `l1-async-follow` で二重起動だけを防ぐ。

## 負荷の上限

| 値 | 既定 |
| --- | --- |
| 1 回の起動で取りに行く行 | 12 行まで |
| 1 回の起動で同じホストへ | 2 行まで |
| 同じ行の間隔 | 6 時間以上 |
| 1 行あたりの回数 | 6 回で打ち切り（`final`） |
| 1 回の GET の時間切れ | 10 秒 |
| 本文を読む上限 | 256 KiB |
| 行の古さ | 支払いから 10 分以上・120 日以内 |
| 起動の間隔（vercel.json） | 6 時間ごと（毎時 45 分） |

## 記録の形（`raw_response_meta.asyncResult`）

`{ fetchedAt, firstFetchedAt, httpStatus, bytes, contentType, attempts, outcome, delivered, final }`

`outcome` は `delivered`（JSON の本文の status が完了の語のときだけ。公開の規則の文「the answer says the job is complete」と同じ）・`pending`（202・status が処理中の語）・`failed`（売り手が失敗・取消・期限切れと答えた）・`gone`（404・410）・`error`（その他の 4xx・5xx）・`unknown`（2xx だが status の無い JSON・JSON でない本文・空。JSON でない本文に処理中の語があれば `pending`。どちらも final にしない）・`refused`（行き先が規則に合わない）・`unreachable`（時間切れ・接続できない）。

HTTP 200 だけでは届いたにしない。本番で、結果の URL が 200 と `"status":"processing"` を返す売り手がある（2026-12-08 の手の確認）。

## 規則の版（2026-12-08.2）

- 版の行は `src/lib/decision/rules-version.ts` の `ASYNC_RESULT_RULES_ROW`（発効 `2026-12-08T06:00:00.000Z`）。
- 発効より前は、スイッチが入っていても取りに行かない（`before_rules_effective`）。
- 届いたに数えるのは `asyncResult.fetchedAt` が発効の後の行だけ（`delivery.ts asyncMetaDeliveredSql`）。発効より前の判定と公開の数は遡って変わらない。
- 規則の文の 1 文（`rules-text.ts ASYNC_RESULT_RULE_TEXT`）は 2026-12-08.2 の文にだけ入る。
- スイッチが止まっているとき、判定の数と理由の文は origin/main と同じ（`tests/fixtures/async-follow-off-main-snapshot.json`）。違うのは版名と規則の 1 文だけで、試験がその差だけを許す。
- 静的な面（`public/llms-full-prose.txt`・`docs/openapi.yaml`・MCP の生成物）は 2026-12-08.2 で書き出し済み。発効は過去（12/08 06:00Z）なので、日付で古くなる仕掛けは無い。数え始めは発効ではなく `fetchedAt`（スイッチを入れた後の GET）で決まるので、発効を過去にしても過去の数は変わらない。

## 判定と公開の数への効き方

- `delivered: true` の行は、`isDelivered`（TS）と `deliveredPredicate`（SQL）で届いた行に数える。判定の `n_delivered` に入り、`l1_paid_result_unseen` と `l1.settledResultUnseen` から外れる。
- 届いていない行（`pending`・`gone`・`failed`・回数切れ）は、今の「見届けていない」のまま。`l1_paid_not_delivered` と `settled_not_delivered` には入らない（売り手を責める側に入れない）。
- L2（宣言との照合）は、本文を見た最後の配達を読む。取りに行って届いた 202 は L2 の材料にしない（有料の応答の本文は 202 の受付なので）。
- 購入の判断（`l1-runner.ts` の実績の関門・測り直しの候補、`retest-sellers-sql.ts`）は `deliveredHttpOnlyPredicate`（以前の `deliveredPredicate` と同じ文字列）を使う。この cron は署名・支払い・購入の選び方を変えない。

## 入れる前に確かめること

1. `GET /api/cron/l1-async-follow`（`Authorization: Bearer $CRON_SECRET`）を、スイッチを入れる前に 1 回呼び、`{"ok":true,"enabled":false,"reason":"no_flag_row"}` が返ること。
2. スイッチを入れた後の最初の起動の `outcomes` と、書いた行の `asyncResult` を読み取りで確かめる。
