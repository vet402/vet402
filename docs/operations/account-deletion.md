# アカウントや鍵を消すとき

2026-12-08 から、本人はダッシュボードの API keys の画面（`/dashboard/keys` の Delete account）で自分のアカウントを消せる。経路は `DELETE /api/dashboard/account`、本体は `src/lib/db/account-deletion.ts`。本人確認はダッシュボードのセッションと、その場で入れ直した同じ持ち主の鍵の 2 つ。下の「アカウント」節の SQL と同じことを 1 文で行い、加えて dashboard_sessions・webhooks・watchlist_entries・x402_payee_watchers・自分用の customer_lists を消し、trust_events の `api_key_id` を NULL にする。`api_usage`・`owner_usage`・`x402_payments`・`prepaid_*`・`verdict_outcomes` は触らない。

金が結び付いたアカウント（`stripe_customer_id` か `stripe_subscription_id` がある・プランが free でない鍵かアカウント・`prepaid_purchases` がある）は、画面からは消せない（409 `billing_attached`）。この場合と、本人がサポートのメールで頼んだ場合は、運用者が本番の **vouch** DB（neondb ではない）で下の手順を手で流す。Stripe の購読の解約と前払いの残りの扱いは、この手順の外で先に決める。

Pro の USDC の支払いが確定していない間（`payment_authorizations` の `pro_usdc` の行が received・settling・pending・released、または settled でまだ付与していない）も、画面からは消せない（409 `usdc_payment_in_progress`）。再送か 5 分ごとの見回りで成立か失敗に決まれば消せる。手で流す時も、先にこの行が無いことを確かめる。見回りが 1 時間たっても決められない行（チェーンの記録から読めない等。`historicalUnresolved` で数える）は、運営者がその署名の nonce と受取先への着金をチェーンで開いて読み、着金があれば付与か返金を、無ければ失敗を記録してから消す。

`decision_usage_daily` の件数は数字として残す。鍵の行を消す前に、その時点の `owner_relation` を `relation_snapshot` へ写し、`api_key_id` をその鍵だけの新しい uuid に替える。新しい uuid は `api_keys` に無い。消したあとに `owner_relation` を変えても、日次の行の区分は動かない。公開表がまだ固定されていない月では、持ち主を `owner_snapshot`（無ければ置き換えた uuid）で 1 人として数える。固定済みの月は `decision_usage_monthly_published` のまま動かない。`api_usage` はこの手順では書き換えない。

鍵 id は鍵ごとに新しい uuid にする。1 つに寄せると主キー `(day, api_key_id, chain)` がぶつかる。人数は鍵 id ではなく `owner_snapshot` で数える。

鍵の行を先に消すと、区分を読めなくなる。必ず先にこの UPDATE を流す。

失効（`revoked_at`）は削除ではない。ここでは何もしない。

## アカウント

そのアカウントの `user_id` を持つ鍵を、まとめて切り離す。`__ACCOUNT_ID__` を `api_keys.user_id` の値（ふつうは `accounts.id`。アカウントの行が無い古い鍵は、`ensureOwnerUserId` が入れた鍵自身の id）に置き換えてから流す。`user_id` が NULL の鍵は入らない。

鍵ごとに新しい uuid を付け、そのアカウントの行は全部、1 つの新しい持ち主の uuid（`owner_snapshot`）にそろえる。鍵を 3 本持っていた 1 人は、消したあとも 1 人と数える。前に「鍵 1 本」で切り離した行（`owner_snapshot` がこのアカウントの id）も、同じ新しい uuid に替える。アカウントの id は残らない。

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TEMP TABLE deletion_owner ON COMMIT DROP AS SELECT gen_random_uuid() AS owner_id;

WITH doomed AS (
  SELECT id, owner_relation
  FROM api_keys
  WHERE user_id = '__ACCOUNT_ID__'::uuid
),
assigned AS MATERIALIZED (
  SELECT id AS old_id, owner_relation, gen_random_uuid() AS new_id
  FROM doomed
)
UPDATE decision_usage_daily AS d
SET api_key_id = assigned.new_id,
    relation_snapshot = assigned.owner_relation,
    owner_snapshot = (SELECT owner_id FROM deletion_owner)
FROM assigned
WHERE d.api_key_id = assigned.old_id;

UPDATE decision_usage_daily
SET owner_snapshot = (SELECT owner_id FROM deletion_owner)
WHERE owner_snapshot = '__ACCOUNT_ID__'::uuid;

-- 2026-12-07: 鍵ごとの入口（api_key_entry）は鍵の内部 id を持つので、鍵と一緒に消す（プライバシーポリシーの Retention）。
DELETE FROM api_key_entry
WHERE api_key_id IN (SELECT id FROM api_keys WHERE user_id = '__ACCOUNT_ID__'::uuid);

-- 2026-12-08: 使われていない鍵の案内メールの記録（key_onboarding_mail）は持ち主の id を持つので、アカウントと一緒に消す（プライバシーポリシーの Retention）。
DELETE FROM key_onboarding_mail WHERE owner_id = '__ACCOUNT_ID__'::uuid;

COMMIT;
```

## 鍵 1 本

`__API_KEY_ID__` を `api_keys.id` に置き換えてから流す。アカウントは残るので、持ち主は `owner_snapshot` にそのアカウントの id を残す（あとでアカウントを消すと、上の手順が新しい uuid に替える）。アカウントの無い鍵は `owner_snapshot` が NULL のままで、置き換えた鍵 id を 1 人と数える。

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';

WITH doomed AS (
  SELECT id, owner_relation, user_id
  FROM api_keys
  WHERE id = '__API_KEY_ID__'::uuid
),
assigned AS MATERIALIZED (
  SELECT id AS old_id, owner_relation, user_id, gen_random_uuid() AS new_id
  FROM doomed
)
UPDATE decision_usage_daily AS d
SET api_key_id = assigned.new_id,
    relation_snapshot = assigned.owner_relation,
    owner_snapshot = assigned.user_id
FROM assigned
WHERE d.api_key_id = assigned.old_id;

DELETE FROM api_key_entry WHERE api_key_id = '__API_KEY_ID__'::uuid;

COMMIT;
```

## そのあと

使い方の行が鍵を指さなくなったら、鍵とアカウントの行を消す。`client_usage_keyed_daily` と `client_usage_paid_daily` は鍵の id を持たないので触らない。`api_usage` など、ほかの表に残る鍵 id は、このファイルの対象外。件数の表だけ先に切り離す。

区分の付け方と、公開しない鍵ごとの SELECT は `docs/operations/api-key-owner-relation.md`。
