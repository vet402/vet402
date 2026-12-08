// ============================================================
// 管理の経路が admin_actions に書くこと（2026-12-08 監査 round 2）を、本物の handler と本物の Postgres で。
//
//   - POST /api/admin/spending-halt: 停止の後に spending_halt.set の行。actor は body.by
//   - admin_actions の表が無くても停止は効く（runtime_flags が書かれ 200）。応答は admin_action_logged: false
//   - POST / DELETE /api/admin/global-lists: global_blacklist.add / .remove の行。外す行が無ければ記録しない
//
// 接続先は TEST_DATABASE_URL のローカル DB の専用スキーマだけ（__setDbForTests）。本番の停止の行には届かない
// （2026-11-10 の事故の型。process.env.DATABASE_URL は消してから始める）。Postgres が無ければ skip。
// ============================================================
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import * as schema from "@/lib/db/schema";
import { __setDbForTests } from "@/lib/db/client";
import { POST as haltPost } from "@/app/api/admin/spending-halt/route";
import { POST as listAdd, DELETE as listRemove } from "@/app/api/admin/global-lists/route";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

delete process.env.DATABASE_URL;

const URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://takeshi@localhost:5432/vet402_scoring_test";
const SCHEMA = "vet402_admin_actions_routes";
const SECRET = "test-admin-secret-admin-actions-1208";
const WALLET = "0x00000000000000000000000000000000000000c1";

let sql: ReturnType<typeof postgres> | null = null;
let reachable = false;

function req(path: string, method: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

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
  // public は外す: CI の DB には schema.ts から作った public.admin_actions があり、「表が無い」場面が作れない（2026-12-08 CI run 47989235064）
  await sql.unsafe(`SET search_path TO ${SCHEMA}`);
  await sql.unsafe(`
    CREATE TABLE runtime_flags (name text PRIMARY KEY, enabled boolean NOT NULL, reason text,
      updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);
    CREATE TABLE customer_lists (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id uuid, wallet text NOT NULL,
      list_type text NOT NULL, created_at timestamptz DEFAULT now());
    CREATE UNIQUE INDEX customer_lists_scope_unique ON customer_lists (api_key_id, wallet);
    CREATE TABLE operator_overrides (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, wallet text NOT NULL,
      action text NOT NULL, reason text NOT NULL, created_at timestamptz DEFAULT now());
    CREATE TABLE cache_epochs (scope text PRIMARY KEY, epoch bigint NOT NULL DEFAULT 0);
    CREATE TABLE ip_rate_limits (bucket_key text PRIMARY KEY, count bigint NOT NULL DEFAULT 0, reset_at timestamptz NOT NULL);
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

afterEach(() => {
  delete process.env.ADMIN_SECRET;
});

test("admin_actions が無くても停止は効き、応答が記録の失敗を言う", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  process.env.ADMIN_SECRET = SECRET;
  const res = await haltPost(req("/api/admin/spending-halt", "POST", { enabled: true, reason: "drill", by: "takeshi" }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.enabled, true);
  assert.equal(body.admin_action_logged, false);
  const [flag] = await sql!`SELECT enabled FROM runtime_flags WHERE name = 'l1_spending_halt'`;
  assert.equal(flag.enabled, true);
});

test("migration の後は、停止・再開のたびに 1 行ずつ足される", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  await sql!.unsafe(readFileSync("scripts/sql/2026-12-08-admin-actions.sql", "utf8"));
  process.env.ADMIN_SECRET = SECRET;
  const stop = await haltPost(req("/api/admin/spending-halt", "POST", { enabled: true, reason: "incident 1", by: "takeshi" }));
  assert.equal((await stop.json()).admin_action_logged, true);
  const resume = await haltPost(req("/api/admin/spending-halt", "POST", { enabled: false, reason: "fixed" }));
  assert.equal((await resume.json()).admin_action_logged, true);

  const rows = await sql!`SELECT actor, action, target, detail FROM admin_actions ORDER BY id`;
  assert.deepEqual(
    rows.map((r) => ({ actor: r.actor, action: r.action, target: r.target, detail: r.detail })),
    [
      { actor: "takeshi", action: "spending_halt.set", target: "l1_spending_halt", detail: { enabled: true, reason: "incident 1" } },
      { actor: "admin", action: "spending_halt.set", target: "l1_spending_halt", detail: { enabled: false, reason: "fixed" } },
    ],
  );
});

test("全体の blacklist に足す・外すが記録され、外す行が無いときは記録しない", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  process.env.ADMIN_SECRET = SECRET;
  const added = await listAdd(
    req("/api/admin/global-lists", "POST", { wallet: WALLET, listType: "blacklist", reason: "drainer", by: "takeshi" }),
  );
  assert.equal(added.status, 201);
  assert.equal((await added.json()).admin_action_logged, true);

  const removed = await listRemove(req("/api/admin/global-lists", "DELETE", { wallet: WALLET, reason: "appeal" }));
  assert.equal(removed.status, 200);
  const removedBody = await removed.json();
  assert.equal(removedBody.removed, true);
  assert.equal(removedBody.admin_action_logged, true);

  const again = await listRemove(req("/api/admin/global-lists", "DELETE", { wallet: WALLET, reason: "appeal" }));
  const againBody = await again.json();
  assert.equal(againBody.removed, false);
  assert.equal(againBody.admin_action_logged, false);

  const rows = await sql!`SELECT actor, action, target, detail FROM admin_actions WHERE action LIKE 'global_blacklist.%' ORDER BY id`;
  assert.deepEqual(
    rows.map((r) => ({ actor: r.actor, action: r.action, target: r.target, detail: r.detail })),
    [
      { actor: "takeshi", action: "global_blacklist.add", target: WALLET, detail: { reason: "drainer" } },
      { actor: "admin", action: "global_blacklist.remove", target: WALLET, detail: { reason: "appeal" } },
    ],
  );
});
