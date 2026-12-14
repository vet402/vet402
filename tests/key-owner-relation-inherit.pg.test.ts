// ============================================================
// 新しい鍵は、同じ口座（api_keys.user_id）の有効な鍵の owner_relation を受け継ぐ（2026-12-14）。
//   - 有効な鍵の印が 1 種類だけなら、その値を付ける（self / related / external / prezenti_grantee）
//   - 印の無い口座・新しい口座・user_id の無い鍵は NULL（未分類のまま）
//   - 失効した鍵の印は見ない（有効な鍵だけ）。有効な鍵の印が食い違うときも NULL（推測しない）
//   - 同時に作っても、どちらも同じ規則
// 背景: 試験鍵に印が無く、週の判定で外部の鍵が多く見えた（2026-12-14）。
// 鍵を作る入口は 3 つ: createApiKey（ダッシュボード・scripts/create-api-key.ts）、
// createAccountWithApiKey（/api/signup・新しい口座なので前の鍵は無い）、
// pro-keyless の issueFirstKey（口座に鍵が 1 本も無いときだけ作る）。受け継ぐ元があり得るのは createApiKey だけ。
// ============================================================
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("key owner_relation inherit (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "key-owner-relation-inherit-test-pepper";

  const rowsOf = <T,>(raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows) as T[];

  async function db() {
    const { getDb } = await import("@/lib/db/client");
    return getDb()!;
  }

  async function account(label: string): Promise<string> {
    const d = await db();
    const rows = rowsOf<{ id: string }>(
      await d.execute(sql`INSERT INTO accounts (email) VALUES (${`${label}-${crypto.randomUUID()}@relation-inherit.test`}) RETURNING id::text AS id`),
    );
    return rows[0].id;
  }

  async function labeledKey(userId: string, relation: string | null, revoked = false): Promise<string> {
    const d = await db();
    const rows = rowsOf<{ id: string }>(
      await d.execute(sql`
        INSERT INTO api_keys (user_id, name, key_hash, plan, owner_relation, revoked_at)
        VALUES (${userId}::uuid, 'relation-inherit-seed', ${`seed-${crypto.randomUUID()}`}, 'free', ${relation},
                ${revoked ? sql`now()` : sql`NULL`})
        RETURNING id::text AS id
      `),
    );
    return rows[0].id;
  }

  async function relationOf(id: string): Promise<string | null> {
    const d = await db();
    const rows = rowsOf<{ r: string | null }>(
      await d.execute(sql`SELECT owner_relation AS r FROM api_keys WHERE id = ${id}::uuid`),
    );
    return rows[0].r;
  }

  test("createApiKey は同じ口座の有効な鍵の owner_relation を受け継ぐ", async (t) => {
    const { createApiKey } = await import("@/lib/db/api-keys");

    for (const relation of ["self", "related", "external", "prezenti_grantee"] as const) {
      await t.test(`${relation} の鍵を持つ口座 → ${relation}`, async () => {
        const uid = await account(relation);
        await labeledKey(uid, relation);
        const created = await createApiKey({ userId: uid, name: "inherit" });
        assert.equal(await relationOf(created.id), relation);
      });
    }

    await t.test("印の無い鍵だけの口座 → NULL", async () => {
      const uid = await account("unlabeled");
      await labeledKey(uid, null);
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("鍵の無い新しい口座 → NULL", async () => {
      const uid = await account("fresh");
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("user_id の無い鍵（scripts/create-api-key.ts）→ NULL", async () => {
      const created = await createApiKey({ name: "no-owner" });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("失効した self の鍵しか無い口座 → NULL（有効な鍵だけを見る）", async () => {
      const uid = await account("revoked-self");
      await labeledKey(uid, "self", true);
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("失効した external と有効な self → self", async () => {
      const uid = await account("revoked-external-active-self");
      await labeledKey(uid, "external", true);
      await labeledKey(uid, "self");
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), "self");
    });

    await t.test("有効な self と印の無い鍵 → self（印の無い鍵は数えない）", async () => {
      const uid = await account("self-plus-null");
      await labeledKey(uid, null);
      await labeledKey(uid, "self");
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), "self");
    });

    await t.test("有効な鍵の印が食い違う（self と external）→ NULL（推測しない）", async () => {
      const uid = await account("conflict");
      await labeledKey(uid, "self");
      await labeledKey(uid, "external");
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("別の口座の印は受け継がない", async () => {
      const other = await account("other");
      await labeledKey(other, "self");
      const uid = await account("mine");
      const created = await createApiKey({ userId: uid });
      assert.equal(await relationOf(created.id), null);
    });

    await t.test("同時に 2 本作る → 両方 related", async () => {
      const uid = await account("concurrent-related");
      await labeledKey(uid, "related");
      const [a, b] = await Promise.all([createApiKey({ userId: uid }), createApiKey({ userId: uid })]);
      assert.equal(await relationOf(a.id), "related");
      assert.equal(await relationOf(b.id), "related");
    });

    await t.test("同時に 2 本作る（印の無い口座）→ 両方 NULL", async () => {
      const uid = await account("concurrent-null");
      const [a, b] = await Promise.all([createApiKey({ userId: uid }), createApiKey({ userId: uid })]);
      assert.equal(await relationOf(a.id), null);
      assert.equal(await relationOf(b.id), null);
    });

    await t.test("返り値の形は変わらない（id・key・plan だけ）", async () => {
      const uid = await account("shape");
      await labeledKey(uid, "self");
      const created = await createApiKey({ userId: uid, plan: "pro" });
      assert.deepEqual(Object.keys(created).sort(), ["id", "key", "plan"]);
      assert.equal(created.plan, "pro");
    });
  });
}
