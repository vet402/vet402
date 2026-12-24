// ============================================================
// 利用者が自分のアカウントを消す（2026-12-08 監査 round 2・G 法務 / H 継続「削除を自分でできない」）。
//
// 手で流していた docs/operations/account-deletion.md の「アカウント」節を、1 つの SQL 文にしたもの。
// neon-http には対話のトランザクションが無いので、書き込みは全部 1 文の CTE に入れる（途中で止まらない）。
//
// 消すもの（その持ち主 = api_keys.user_id の鍵すべてについて）:
//   accounts の行（メールアドレス）・api_keys の行・dashboard_sessions・webhooks・watchlist_entries・
//   x402_payee_watchers・customer_lists（その鍵の自分用の一覧。全体の blacklist は api_key_id が NULL なので入らない）・
//   api_key_entry・key_onboarding_mail
// 切り離すもの:
//   decision_usage_daily と hook_usage_daily … 鍵ごとに新しい uuid、持ち主は 1 つの新しい uuid（owner_snapshot）。件数と区分は残る
//   trust_events（問い合わせの記録）… api_key_id を NULL にする。行は保持期間どおり purge-logs が消す
//     （鍵の無い行を free の 90 日で消す文は src/lib/cron/log-retention.ts。2026-12-08 privacy D1 まではこの行を拾えていなかった）
// 触らないもの（プライバシーポリシーどおり、または金の記録）:
//   api_usage（課金の件数。元の鍵 id のまま残す）・owner_usage・x402_payments（支払いの証拠）・
//   prepaid_*・verdict_outcomes・公開の台帳と購入記録・record_subscriptions / waitlist_entries（メール単位の別の窓口）
//
// 金が結び付いたアカウントは、この経路では消さない（決済・返金の経路に触れないため）:
//   Stripe の顧客 / 購読がある・有料プラン・前払いを買ったことがある → billing_attached を返し、サポートへ。
// 判定と書き込みは同じ 1 文の中なので、判定の後に状態が変わる隙は無い。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "./client";

export type AccountDeletionResult =
  | {
      status: "deleted";
      keys: number;
      accounts: number;
      usageRowsDetached: number;
      queryLogsUnlinked: number;
    }
  | { status: "billing_attached" }
  | { status: "not_found" };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  const rows = (raw as { rows?: unknown })?.rows;
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
}

function num(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

/**
 * ownerId（api_keys.user_id）の鍵とアカウントを消す。呼ぶ前に本人であることを確かめておくこと
 * （src/app/api/dashboard/account/route.ts が、セッションと、その場で入れ直した鍵の両方を見る）。
 */
async function hookUsageDailyPresent(db: NonNullable<ReturnType<typeof getDb>>): Promise<boolean> {
  const row = rowsOf(await db.execute(sql`SELECT to_regclass('public.hook_usage_daily') IS NOT NULL AS ok`))[0] as
    | { ok: boolean }
    | undefined;
  return row?.ok === true;
}

export async function deleteAccountForOwner(ownerId: string): Promise<AccountDeletionResult> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const withHook = await hookUsageDailyPresent(db);

  const raw = await db.execute(withHook ? sql`
    WITH
    doomed_keys AS (
      SELECT id, owner_relation, plan FROM api_keys WHERE user_id = ${ownerId}::uuid
    ),
    blocked AS (
      SELECT 1 FROM accounts
       WHERE id = ${ownerId}::uuid
         AND (stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL OR plan <> 'free')
      UNION ALL
      SELECT 1 FROM doomed_keys WHERE plan <> 'free'
      UNION ALL
      SELECT 1 FROM prepaid_purchases WHERE user_id = ${ownerId}::uuid
    ),
    go AS MATERIALIZED (
      SELECT gen_random_uuid() AS new_owner
       WHERE NOT EXISTS (SELECT 1 FROM blocked) AND EXISTS (SELECT 1 FROM doomed_keys)
    ),
    assigned AS MATERIALIZED (
      SELECT k.id AS old_id, k.owner_relation, gen_random_uuid() AS new_id
        FROM doomed_keys k CROSS JOIN go
    ),
    usage_rekeyed AS (
      UPDATE decision_usage_daily AS d
         SET api_key_id = a.new_id,
             relation_snapshot = a.owner_relation,
             owner_snapshot = (SELECT new_owner FROM go)
        FROM assigned a
       WHERE d.api_key_id = a.old_id
      RETURNING 1
    ),
    usage_owner AS (
      UPDATE decision_usage_daily
         SET owner_snapshot = (SELECT new_owner FROM go)
       WHERE owner_snapshot = ${ownerId}::uuid
         AND EXISTS (SELECT 1 FROM go)
         AND api_key_id NOT IN (SELECT old_id FROM assigned)
      RETURNING 1
    ),
    hook_rekeyed AS (
      UPDATE hook_usage_daily AS d
         SET api_key_id = a.new_id,
             relation_snapshot = a.owner_relation,
             owner_snapshot = (SELECT new_owner FROM go)
        FROM assigned a
       WHERE d.api_key_id = a.old_id
      RETURNING 1
    ),
    hook_owner AS (
      UPDATE hook_usage_daily
         SET owner_snapshot = (SELECT new_owner FROM go)
       WHERE owner_snapshot = ${ownerId}::uuid
         AND EXISTS (SELECT 1 FROM go)
         AND api_key_id NOT IN (SELECT old_id FROM assigned)
      RETURNING 1
    ),
    logs_unlinked AS (
      UPDATE trust_events SET api_key_id = NULL
       WHERE api_key_id IN (SELECT old_id FROM assigned)
      RETURNING 1
    ),
    entry_gone AS (DELETE FROM api_key_entry WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    mail_gone AS (
      DELETE FROM key_onboarding_mail WHERE owner_id = ${ownerId}::uuid AND EXISTS (SELECT 1 FROM go) RETURNING 1
    ),
    sessions_gone AS (DELETE FROM dashboard_sessions WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    webhooks_gone AS (DELETE FROM webhooks WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    watchlist_gone AS (DELETE FROM watchlist_entries WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    watchers_gone AS (DELETE FROM x402_payee_watchers WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    lists_gone AS (DELETE FROM customer_lists WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    keys_gone AS (DELETE FROM api_keys WHERE id IN (SELECT old_id FROM assigned) RETURNING 1),
    account_gone AS (
      DELETE FROM accounts WHERE id = ${ownerId}::uuid AND EXISTS (SELECT 1 FROM go) RETURNING 1
    )
    SELECT
      (SELECT count(*) FROM doomed_keys)::int AS found_keys,
      (SELECT count(*) FROM blocked)::int AS blocked,
      (SELECT count(*) FROM keys_gone)::int AS keys,
      (SELECT count(*) FROM account_gone)::int AS accounts,
      ((SELECT count(*) FROM usage_rekeyed) + (SELECT count(*) FROM usage_owner)
        + (SELECT count(*) FROM hook_rekeyed) + (SELECT count(*) FROM hook_owner))::int AS usage_rows,
      (SELECT count(*) FROM logs_unlinked)::int AS logs,
      (SELECT count(*) FROM entry_gone)::int AS entries,
      (SELECT count(*) FROM mail_gone)::int AS mails,
      (SELECT count(*) FROM sessions_gone)::int AS sessions,
      (SELECT count(*) FROM webhooks_gone)::int AS webhooks,
      (SELECT count(*) FROM watchlist_gone)::int AS watchlist,
      (SELECT count(*) FROM watchers_gone)::int AS watchers,
      (SELECT count(*) FROM lists_gone)::int AS lists
  ` : sql`
    WITH
    doomed_keys AS (
      SELECT id, owner_relation, plan FROM api_keys WHERE user_id = ${ownerId}::uuid
    ),
    blocked AS (
      SELECT 1 FROM accounts
       WHERE id = ${ownerId}::uuid
         AND (stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL OR plan <> 'free')
      UNION ALL
      SELECT 1 FROM doomed_keys WHERE plan <> 'free'
      UNION ALL
      SELECT 1 FROM prepaid_purchases WHERE user_id = ${ownerId}::uuid
    ),
    go AS MATERIALIZED (
      SELECT gen_random_uuid() AS new_owner
       WHERE NOT EXISTS (SELECT 1 FROM blocked) AND EXISTS (SELECT 1 FROM doomed_keys)
    ),
    assigned AS MATERIALIZED (
      SELECT k.id AS old_id, k.owner_relation, gen_random_uuid() AS new_id
        FROM doomed_keys k CROSS JOIN go
    ),
    usage_rekeyed AS (
      UPDATE decision_usage_daily AS d
         SET api_key_id = a.new_id,
             relation_snapshot = a.owner_relation,
             owner_snapshot = (SELECT new_owner FROM go)
        FROM assigned a
       WHERE d.api_key_id = a.old_id
      RETURNING 1
    ),
    usage_owner AS (
      UPDATE decision_usage_daily
         SET owner_snapshot = (SELECT new_owner FROM go)
       WHERE owner_snapshot = ${ownerId}::uuid
         AND EXISTS (SELECT 1 FROM go)
         AND api_key_id NOT IN (SELECT old_id FROM assigned)
      RETURNING 1
    ),
    logs_unlinked AS (
      UPDATE trust_events SET api_key_id = NULL
       WHERE api_key_id IN (SELECT old_id FROM assigned)
      RETURNING 1
    ),
    entry_gone AS (DELETE FROM api_key_entry WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    mail_gone AS (
      DELETE FROM key_onboarding_mail WHERE owner_id = ${ownerId}::uuid AND EXISTS (SELECT 1 FROM go) RETURNING 1
    ),
    sessions_gone AS (DELETE FROM dashboard_sessions WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    webhooks_gone AS (DELETE FROM webhooks WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    watchlist_gone AS (DELETE FROM watchlist_entries WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    watchers_gone AS (DELETE FROM x402_payee_watchers WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    lists_gone AS (DELETE FROM customer_lists WHERE api_key_id IN (SELECT old_id FROM assigned) RETURNING 1),
    keys_gone AS (DELETE FROM api_keys WHERE id IN (SELECT old_id FROM assigned) RETURNING 1),
    account_gone AS (
      DELETE FROM accounts WHERE id = ${ownerId}::uuid AND EXISTS (SELECT 1 FROM go) RETURNING 1
    )
    SELECT
      (SELECT count(*) FROM doomed_keys)::int AS found_keys,
      (SELECT count(*) FROM blocked)::int AS blocked,
      (SELECT count(*) FROM keys_gone)::int AS keys,
      (SELECT count(*) FROM account_gone)::int AS accounts,
      ((SELECT count(*) FROM usage_rekeyed) + (SELECT count(*) FROM usage_owner))::int AS usage_rows,
      (SELECT count(*) FROM logs_unlinked)::int AS logs,
      (SELECT count(*) FROM entry_gone)::int AS entries,
      (SELECT count(*) FROM mail_gone)::int AS mails,
      (SELECT count(*) FROM sessions_gone)::int AS sessions,
      (SELECT count(*) FROM webhooks_gone)::int AS webhooks,
      (SELECT count(*) FROM watchlist_gone)::int AS watchlist,
      (SELECT count(*) FROM watchers_gone)::int AS watchers,
      (SELECT count(*) FROM lists_gone)::int AS lists
  `);

  const row = rowsOf(raw)[0] ?? {};
  if (num(row.blocked) > 0) return { status: "billing_attached" };
  if (num(row.found_keys) === 0) return { status: "not_found" };
  return {
    status: "deleted",
    keys: num(row.keys),
    accounts: num(row.accounts),
    usageRowsDetached: num(row.usage_rows),
    queryLogsUnlinked: num(row.logs),
  };
}
