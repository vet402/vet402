// ============================================================
// 利用者が自分のアカウントを消す（2026-12-08 監査 round 2）— deleteAccountForOwner を本物の Postgres で。
//
// 固定すること（プライバシーポリシーの Retention・docs/operations/account-deletion.md と同じ約束）:
//   - その持ち主の鍵・アカウント（メール）・セッション・webhook・watchlist・payee watcher・自分用の一覧・
//     api_key_entry・key_onboarding_mail が消える
//   - decision_usage_daily は件数と区分を残し、鍵 id は新しい uuid、持ち主は 1 つの新しい uuid にそろう
//   - trust_events は行を残して鍵との結び付きだけ外す
//   - api_usage（課金の件数）・x402_payments・全体の blacklist・他人の行は動かない
//   - 金が結び付いたアカウント（Stripe・有料・前払い）は 1 行も消さず billing_attached
// 表は列を絞った形で専用スキーマに作る。Postgres が無ければ skip。
// ============================================================
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { __setDbForTests } from "@/lib/db/client";
import { deleteAccountForOwner } from "@/lib/db/account-deletion";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://takeshi@localhost:5432/vet402_scoring_test";
const SCHEMA = "vet402_account_deletion";

const OWNER = "11111111-1111-4111-8111-111111111111";
const KEY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // 同じ持ち主の失効済みの鍵
const DETACHED_EARLIER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // 前に「鍵 1 本」で切り離した行の鍵 id
const OTHER_OWNER = "22222222-2222-4222-8222-222222222222";
const OTHER_KEY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

let sql: ReturnType<typeof postgres> | null = null;
let reachable = false;

before(async () => {
  try {
    assertTestDatabaseIsNotProduction(URL);
    sql = postgres(URL, { max: 1, connect_timeout: 3, onnotice: () => {} });
    await sql`select 1`;
    reachable = true;
  } catch {
    reachable = false;
    if (sql) {
      await sql.end({ timeout: 1 }).catch(() => {});
      sql = null;
    }
    return;
  }
  await sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`;
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await sql.unsafe(`CREATE SCHEMA ${SCHEMA}`);
  await sql.unsafe(`SET search_path TO ${SCHEMA}, public`);
  await sql.unsafe(`
    CREATE TABLE accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE,
      plan text NOT NULL DEFAULT 'free', stripe_customer_id text, stripe_subscription_id text);
    CREATE TABLE api_keys (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, name text,
      key_hash text NOT NULL, plan text NOT NULL DEFAULT 'free', revoked_at timestamptz, owner_relation text);
    CREATE TABLE prepaid_purchases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
      stripe_session_id text NOT NULL, credits integer NOT NULL);
    CREATE TABLE decision_usage_daily (day date NOT NULL, api_key_id uuid NOT NULL, chain text NOT NULL,
      count integer NOT NULL, relation_snapshot text, owner_snapshot uuid, PRIMARY KEY (day, api_key_id, chain));
    CREATE TABLE hook_usage_daily (day date NOT NULL, api_key_id uuid NOT NULL, chain text NOT NULL,
      count integer NOT NULL, relation_snapshot text, owner_snapshot uuid, PRIMARY KEY (day, api_key_id, chain));
    CREATE TABLE trust_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid, wallet text);
    CREATE TABLE api_key_entry (api_key_id uuid PRIMARY KEY, client text NOT NULL);
    CREATE TABLE key_onboarding_mail (owner_id uuid PRIMARY KEY, api_key_id uuid NOT NULL);
    CREATE TABLE dashboard_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid NOT NULL);
    CREATE TABLE webhooks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid NOT NULL, url text);
    CREATE TABLE watchlist_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid NOT NULL, target text);
    CREATE TABLE x402_payee_watchers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wallet text, api_key_id uuid NOT NULL);
    CREATE TABLE customer_lists (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid, wallet text NOT NULL);
    CREATE TABLE api_usage (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid NOT NULL, period text, count int);
    CREATE TABLE x402_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid, tx_hash text NOT NULL);
  `);
  __setDbForTests(drizzle(sql, { schema }));
});

after(async () => {
  __setDbForTests(null);
  if (sql) {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
    await sql.end({ timeout: 5 }).catch(() => {});
    sql = null;
  }
});

async function seed(): Promise<void> {
  const s = sql!;
  await s.unsafe(`TRUNCATE accounts, api_keys, prepaid_purchases, decision_usage_daily, trust_events, api_key_entry,
    key_onboarding_mail, dashboard_sessions, webhooks, watchlist_entries, x402_payee_watchers, customer_lists,
    api_usage, x402_payments`);
  await s`INSERT INTO accounts (id, email) VALUES (${OWNER}, 'me@example.com'), (${OTHER_OWNER}, 'other@example.com')`;
  await s`INSERT INTO api_keys (id, user_id, key_hash, revoked_at, owner_relation) VALUES
    (${KEY_A}, ${OWNER}, 'h-a', NULL, 'external'),
    (${KEY_B}, ${OWNER}, 'h-b', now(), NULL),
    (${OTHER_KEY}, ${OTHER_OWNER}, 'h-c', NULL, 'self')`;
  await s`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, relation_snapshot, owner_snapshot) VALUES
    ('2026-12-01', ${KEY_A}, 'base', 5, NULL, NULL),
    ('2026-12-02', ${KEY_A}, 'base', 3, NULL, NULL),
    ('2026-12-02', ${KEY_B}, 'base', 2, NULL, NULL),
    ('2026-11-20', ${DETACHED_EARLIER}, 'base', 7, 'external', ${OWNER}),
    ('2026-12-01', ${OTHER_KEY}, 'base', 9, NULL, NULL)`;
  for (const k of [KEY_A, KEY_B, OTHER_KEY]) {
    await s`INSERT INTO trust_events (api_key_id, wallet) VALUES (${k}, '0xabc')`;
    await s`INSERT INTO api_key_entry (api_key_id, client) VALUES (${k}, 'curl')`;
    await s`INSERT INTO dashboard_sessions (api_key_id) VALUES (${k})`;
    await s`INSERT INTO webhooks (api_key_id, url) VALUES (${k}, 'https://example.com/hook')`;
    await s`INSERT INTO watchlist_entries (api_key_id, target) VALUES (${k}, '0xabc')`;
    await s`INSERT INTO x402_payee_watchers (api_key_id, wallet) VALUES (${k}, '0xabc')`;
    await s`INSERT INTO customer_lists (api_key_id, wallet) VALUES (${k}, '0xabc')`;
    await s`INSERT INTO api_usage (api_key_id, period, count) VALUES (${k}, '2026-12', 10)`;
    await s`INSERT INTO x402_payments (api_key_id, tx_hash) VALUES (${k}, ${"0xtx-" + k})`;
  }
  await s`INSERT INTO customer_lists (api_key_id, wallet) VALUES (NULL, '0xglobal')`;
  await s`INSERT INTO key_onboarding_mail (owner_id, api_key_id) VALUES (${OWNER}, ${KEY_A}), (${OTHER_OWNER}, ${OTHER_KEY})`;
}

async function count(table: string, where = "TRUE"): Promise<number> {
  const [{ n }] = await sql!.unsafe(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`);
  return n as number;
}

beforeEach(async () => {
  if (reachable) await seed();
});

test("消すもの・切り離すもの・残すものがポリシーどおりに分かれる", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const result = await deleteAccountForOwner(OWNER);
  assert.equal(result.status, "deleted");
  if (result.status !== "deleted") return;
  assert.equal(result.keys, 2);
  assert.equal(result.accounts, 1);
  assert.equal(result.usageRowsDetached, 4);
  assert.equal(result.queryLogsUnlinked, 2);

  const mine = `api_key_id IN ('${KEY_A}', '${KEY_B}')`;
  assert.equal(await count("accounts", `id = '${OWNER}'`), 0);
  assert.equal(await count("api_keys", `user_id = '${OWNER}'`), 0);
  for (const table of ["dashboard_sessions", "webhooks", "watchlist_entries", "x402_payee_watchers", "customer_lists", "api_key_entry"]) {
    assert.equal(await count(table, mine), 0, `${table} にこの持ち主の行が残っている`);
  }
  assert.equal(await count("key_onboarding_mail", `owner_id = '${OWNER}'`), 0);

  // 件数の表: 鍵 id は消えた鍵を指さず、件数の合計は変わらず、持ち主は 1 つの新しい uuid にそろう。
  assert.equal(await count("decision_usage_daily", mine), 0);
  const detached = await sql!`SELECT api_key_id, owner_snapshot, relation_snapshot, count FROM decision_usage_daily
    WHERE api_key_id <> ${OTHER_KEY} ORDER BY day, count`;
  assert.equal(detached.length, 4);
  assert.equal(detached.reduce((a, r) => a + Number(r.count), 0), 17);
  const owners = new Set(detached.map((r) => r.owner_snapshot));
  assert.equal(owners.size, 1);
  assert.notEqual([...owners][0], null);
  assert.notEqual([...owners][0], OWNER);
  const keyIds = detached.filter((r) => r.api_key_id !== DETACHED_EARLIER).map((r) => r.api_key_id);
  assert.equal(keyIds.length, 3);
  assert.equal(new Set(keyIds).size, 2, "行ごとではなく鍵ごとに新しい uuid（KEY_A の 2 行は同じ id）");
  const relA = detached.filter((r) => r.relation_snapshot === "external");
  assert.equal(relA.length, 3, "区分（owner_relation）が relation_snapshot に写る");
  assert.equal(await count("api_keys", `id IN (SELECT api_key_id FROM decision_usage_daily)`) , 1, "新しい鍵 id は api_keys に無い（他人の鍵だけ）");

  // 問い合わせの記録は行を残して結び付きだけ外す。
  assert.equal(await count("trust_events", mine), 0);
  assert.equal(await count("trust_events", "api_key_id IS NULL"), 2);

  // 課金の件数・支払いの証拠は元の鍵 id のまま残る。
  assert.equal(await count("api_usage", mine), 2);
  assert.equal(await count("x402_payments", mine), 2);

  // 全体の blacklist と他人の行は動かない。
  assert.equal(await count("customer_lists", "api_key_id IS NULL"), 1);
  assert.equal(await count("accounts", `id = '${OTHER_OWNER}'`), 1);
  assert.equal(await count("api_keys", `id = '${OTHER_KEY}'`), 1);
  const otherKey = `api_key_id = '${OTHER_KEY}'`;
  for (const table of ["dashboard_sessions", "webhooks", "watchlist_entries", "x402_payee_watchers", "customer_lists", "api_key_entry", "trust_events", "decision_usage_daily"]) {
    assert.equal(await count(table, otherKey), 1, `${table} の他人の行が動いた`);
  }
  assert.equal(await count("key_onboarding_mail", `owner_id = '${OTHER_OWNER}'`), 1);
});

test("Stripe の顧客があるアカウントは何も消さず billing_attached", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  await sql!`UPDATE accounts SET stripe_customer_id = 'cus_test' WHERE id = ${OWNER}`;
  assert.deepEqual(await deleteAccountForOwner(OWNER), { status: "billing_attached" });
  assert.equal(await count("accounts", `id = '${OWNER}'`), 1);
  assert.equal(await count("api_keys", `user_id = '${OWNER}'`), 2);
  assert.equal(await count("decision_usage_daily", `api_key_id = '${KEY_A}'`), 2);
  assert.equal(await count("trust_events", `api_key_id = '${KEY_A}'`), 1);
  assert.equal(await count("key_onboarding_mail", `owner_id = '${OWNER}'`), 1);
  assert.equal(await count("decision_usage_daily", `owner_snapshot = '${OWNER}'`), 1);
});

test("前払いを買ったことがある・有料の鍵がある、も billing_attached", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  await sql!`INSERT INTO prepaid_purchases (user_id, stripe_session_id, credits) VALUES (${OWNER}, 'cs_test', 100)`;
  assert.deepEqual(await deleteAccountForOwner(OWNER), { status: "billing_attached" });
  await sql!`DELETE FROM prepaid_purchases`;
  await sql!`UPDATE api_keys SET plan = 'pro' WHERE id = ${KEY_B}`;
  assert.deepEqual(await deleteAccountForOwner(OWNER), { status: "billing_attached" });
  assert.equal(await count("api_keys", `user_id = '${OWNER}'`), 2);
});

test("アカウントの行が無い古い鍵（user_id = 鍵自身の id）も消せる", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const legacy = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  await sql!`INSERT INTO api_keys (id, user_id, key_hash) VALUES (${legacy}, ${legacy}, 'h-e')`;
  const result = await deleteAccountForOwner(legacy);
  assert.equal(result.status, "deleted");
  if (result.status === "deleted") {
    assert.equal(result.keys, 1);
    assert.equal(result.accounts, 0);
  }
  assert.equal(await count("api_keys", `id = '${legacy}'`), 0);
});

test("鍵の無い持ち主は not_found（何も消さない）", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  assert.deepEqual(await deleteAccountForOwner("33333333-3333-4333-8333-333333333333"), { status: "not_found" });
  assert.equal(await count("accounts"), 2);
});

// ---- Pro の USDC の支払いが確定していない間は消せない（2026-12-28 まとめ 2） ----

test("確定していない USDC の支払いがある間は何も消さず usdc_payment_in_progress。決まれば消せる", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  await sql!.unsafe(`CREATE TABLE payment_authorizations (nonce text PRIMARY KEY, product text NOT NULL, binding_kind text NOT NULL,
    binding_value text NOT NULL, state text NOT NULL, fulfilled_at timestamptz)`);
  try {
    const put = (nonce: string, state: string, over: Record<string, string> = {}) =>
      sql!`INSERT INTO payment_authorizations ${sql!({ nonce, state, product: "pro_usdc", binding_kind: "account", binding_value: OWNER, ...over })}`;
    // 他人の支払い・口座に結び付かない支払い・決まった支払いは止めない（最後に消せることで確かめる）。
    await put("other", "pending", { binding_value: OTHER_OWNER });
    await put("target", "pending", { product: "paid_check", binding_kind: "target" });
    await put("failed", "failed");
    await put("done", "settled", { fulfilled_at: new Date().toISOString() });
    for (const state of ["received", "settling", "pending", "released", "settled"]) {
      await put("open", state);
      assert.deepEqual(await deleteAccountForOwner(OWNER), { status: "usdc_payment_in_progress" }, state);
      assert.equal(await count("accounts", `id = '${OWNER}'`), 1, state);
      assert.equal(await count("api_keys", `user_id = '${OWNER}'`), 2, state);
      assert.equal(await count("decision_usage_daily", `api_key_id = '${KEY_A}'`), 2, state);
      assert.equal(await count("trust_events", `api_key_id = '${KEY_A}'`), 1, state);
      await sql!`DELETE FROM payment_authorizations WHERE nonce = 'open'`;
    }
    assert.equal((await deleteAccountForOwner(OWNER)).status, "deleted");
  } finally {
    await sql!`DROP TABLE payment_authorizations`;
  }
});
