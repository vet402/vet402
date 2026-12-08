// ============================================================
// admin_actions（2026-12-08 監査 round 2）— 管理操作の記録が、本物の Postgres で
//   1. 誰・いつ・何を・対象・理由を 1 行に残す
//   2. 追記だけ（UPDATE・DELETE・TRUNCATE をトリガが拒む）
//   3. 表が無くても例外を投げず false を返す（支出の停止を記録の都合で止めない）
// ことを固定する。表はリポの migration（scripts/sql/2026-12-08-admin-actions.sql）をそのまま流して作る。
// 他の .pg テストと競らないよう、専用のスキーマに置く。Postgres が無ければ skip。
// ============================================================
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import * as schema from "@/lib/db/schema";
import { __setDbForTests } from "@/lib/db/client";
import { recordAdminAction } from "@/lib/admin/admin-actions";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://takeshi@localhost:5432/vet402_scoring_test";
const SCHEMA = "vet402_admin_actions";

let sql: ReturnType<typeof postgres> | null = null;
let reachable = false;

const req = () =>
  new NextRequest("http://localhost/api/admin/spending-halt", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.7" },
  });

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
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await sql.unsafe(`CREATE SCHEMA ${SCHEMA}`);
  await sql.unsafe(`SET search_path TO ${SCHEMA}`);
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

test("表がまだ無いときは false を返し、例外を投げない", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const ok = await recordAdminAction({
    action: "spending_halt.set",
    actor: "takeshi",
    target: "l1_spending_halt",
    detail: { enabled: true, reason: "before migration" },
    request: req(),
  });
  assert.equal(ok, false);
});

test("migration を 2 回流しても同じ（冪等）", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const ddl = readFileSync("scripts/sql/2026-12-08-admin-actions.sql", "utf8");
  await sql!.unsafe(ddl);
  await sql!.unsafe(ddl);
  const [{ n }] = await sql!`SELECT count(*)::int AS n FROM admin_actions`;
  assert.equal(n, 0);
});

test("誰・いつ・何を・対象・理由が 1 行に残り、生の IP は残らない", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  process.env.API_KEY_PEPPER = "test-pepper-admin-actions";
  // 本番は vercel（x-vercel-forwarded-for）。試験では x-forwarded-for を読ませる。
  process.env.PROXY_HEADER_SOURCE = "generic";
  try {
    const ok = await recordAdminAction({
      action: "global_blacklist.add",
      actor: "  takeshi  ",
      target: "0x00000000000000000000000000000000000000aa",
      detail: { reason: "drainer" },
      request: req(),
    });
    assert.equal(ok, true);
  } finally {
    delete process.env.API_KEY_PEPPER;
    delete process.env.PROXY_HEADER_SOURCE;
  }
  const rows = await sql!`SELECT actor, action, target, detail, ip_hash, occurred_at FROM admin_actions`;
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.actor, "takeshi");
  assert.equal(row.action, "global_blacklist.add");
  assert.equal(row.target, "0x00000000000000000000000000000000000000aa");
  assert.deepEqual(row.detail, { reason: "drainer" });
  // drizzle の postgres-js は timestamptz を文字列で返すことがある。どちらでも「今」の時刻であることを見る。
  const at = new Date(row.occurred_at as string | Date).getTime();
  assert.ok(Math.abs(Date.now() - at) < 60_000, `occurred_at が今ではない: ${String(row.occurred_at)}`);
  assert.match(String(row.ip_hash), /^[0-9a-f]{32}$/);
  assert.ok(!String(row.ip_hash).includes("203.0.113.7"));
});

test("名乗りが空なら actor は admin", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const ok = await recordAdminAction({
    action: "global_blacklist.remove",
    actor: "   ",
    target: "0x00000000000000000000000000000000000000bb",
    detail: { reason: "appeal accepted" },
    request: req(),
  });
  assert.equal(ok, true);
  const [row] = await sql!`SELECT actor, ip_hash FROM admin_actions WHERE target = '0x00000000000000000000000000000000000000bb'`;
  assert.equal(row.actor, "admin");
  // 鍵（API_KEY_PEPPER）が無いときは IP のハッシュも残さない。
  assert.equal(row.ip_hash, null);
});

test("UPDATE・DELETE・TRUNCATE はトリガが拒む（追記だけ）", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  await assert.rejects(() => sql!`UPDATE admin_actions SET actor = 'someone else'`, /append-only \(UPDATE refused\)/);
  await assert.rejects(() => sql!`DELETE FROM admin_actions`, /append-only \(DELETE refused\)/);
  await assert.rejects(() => sql!`TRUNCATE admin_actions`, /append-only \(TRUNCATE refused\)/);
  const [{ n }] = await sql!`SELECT count(*)::int AS n FROM admin_actions`;
  assert.equal(n, 2);
});

test("決めた 3 つ以外の action は表の CHECK が拒み、false が返る", async (t) => {
  if (!reachable) return t.skip("no Postgres (set TEST_DATABASE_URL)");
  const ok = await recordAdminAction({
    action: "something_else" as never,
    actor: "takeshi",
    target: "x",
    detail: {},
    request: req(),
  });
  assert.equal(ok, false);
});
