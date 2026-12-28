// 名簿の追加は 1 文で保存する。保存できなければ元の登録が残り、503 で知らせる。TEST_DATABASE_URL 必須。
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("list save (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.ADMIN_SECRET = "list-save-test-admin";
  process.env.PROXY_HEADER_SOURCE = "generic";
  const W = `0x${"ab".repeat(20)}`;
  const W2 = `0x${"cd".repeat(20)}`;
  let keyId = "";
  let otherKeyId = "";
  let token = "";
  // route の試験では要求の外なので、cookie の読み手だけを差し替える。
  const headersModule = createRequire(__filename)("next/headers") as { cookies: unknown };
  const originalCookies = headersModule.cookies;
  // 外へ出さない（キャッシュの掃除が登録簿を引く）。
  const originalFetch = globalThis.fetch;

  const ctx = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  };
  const rowsNow = async () => {
    const { db, sql } = await ctx();
    const { rowsOf } = await import("@/lib/settlements/upsert");
    return rowsOf<{ id: string; k: string | null; wallet: string; t: string }>(
      await db.execute(sql`SELECT id::text AS id, api_key_id::text AS k, wallet, list_type AS t FROM customer_lists ORDER BY wallet, k`),
    ).map((r) => ({ ...r }));
  };
  /** 決まった財布への保存だけを、DB の側で失敗させる。 */
  const failSavesOf = async (wallet: string) => {
    const { db, sql } = await ctx();
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION list_save_1228() RETURNS trigger LANGUAGE plpgsql AS
      $f$ BEGIN IF lower(NEW.wallet) = '${wallet}' THEN RAISE EXCEPTION 'save refused'; END IF; RETURN NEW; END $f$`));
    await db.execute(sql.raw(`CREATE OR REPLACE TRIGGER list_save_1228 BEFORE INSERT OR UPDATE ON customer_lists FOR EACH ROW EXECUTE FUNCTION list_save_1228()`));
  };
  /** 最初の n 回の保存を、一意の索引に当たった時と同じ番号で失敗させる（同時の登録の代わり）。 */
  const conflictFirst = async (n: number) => {
    const { db, sql } = await ctx();
    await db.execute(sql.raw(`CREATE SEQUENCE list_save_1228_seq`));
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION list_save_1228() RETURNS trigger LANGUAGE plpgsql AS
      $f$ BEGIN IF nextval('list_save_1228_seq') <= ${n} THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '23505'; END IF; RETURN NEW; END $f$`));
    await db.execute(sql.raw(`CREATE TRIGGER list_save_1228 BEFORE INSERT OR UPDATE ON customer_lists FOR EACH ROW EXECUTE FUNCTION list_save_1228()`));
  };
  /** その表への書き込みだけを失敗させる。 */
  const failWritesTo = async (table: "cache_epochs" | "operator_overrides") => {
    const { db, sql } = await ctx();
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION list_save_1228() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'write refused'; END $f$`));
    await db.execute(sql.raw(`CREATE TRIGGER list_save_1228 BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION list_save_1228()`));
  };
  const allowSaves = async () => {
    const { db, sql } = await ctx();
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS list_save_1228 ON customer_lists`));
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS list_save_1228 ON cache_epochs`));
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS list_save_1228 ON operator_overrides`));
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS list_save_1228()`));
    await db.execute(sql.raw(`DROP SEQUENCE IF EXISTS list_save_1228_seq`));
  };
  const call = async (method: "POST" | "PUT", body: unknown) => {
    const route = await import("@/app/api/dashboard/lists/route");
    const res = await route[method](
      new NextRequest("http://localhost/api/dashboard/lists", {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  before(async () => {
    globalThis.fetch = async () => new Response("{}", { status: 404 });
    const { db, sql } = await ctx();
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { createDashboardSession } = await import("@/lib/dashboard/session");
    const [account] = rowsOf<{ id: string }>(await db.execute(sql`INSERT INTO accounts (email) VALUES ('list-save-1228@example.com') RETURNING id::text AS id`));
    keyId = (await createApiKey({ name: "a", userId: account!.id })).id;
    otherKeyId = (await createApiKey({ name: "b", userId: account!.id })).id;
    token = await createDashboardSession(keyId);
    headersModule.cookies = async () => ({ get: () => ({ value: token }) });
  });
  beforeEach(async () => {
    await allowSaves();
    const { db, sql } = await ctx();
    await db.execute(sql`TRUNCATE customer_lists, ip_rate_limits`);
  });
  after(async () => {
    headersModule.cookies = originalCookies;
    globalThis.fetch = originalFetch;
    await allowSaves();
    const { db, sql } = await ctx();
    await db.execute(sql`TRUNCATE customer_lists, ip_rate_limits`);
    await db.execute(sql`DELETE FROM api_keys WHERE id IN (${keyId}::uuid, ${otherKeyId}::uuid)`);
    await db.execute(sql`DELETE FROM accounts WHERE email = 'list-save-1228@example.com'`);
  });

  test("保存に失敗すると 503 で、元の登録が残る", async () => {
    assert.equal((await call("POST", { wallet: W, listType: "blacklist" })).status, 201);
    const kept = await rowsNow();
    await failSavesOf(W);
    const res = await call("POST", { wallet: W, listType: "whitelist" });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "list_entry_not_saved");
    assert.match(String(res.body.message), /was not saved/);
    assert.deepEqual(await rowsNow(), kept);
  });

  test("同じ財布の登録し直しは 1 行のまま種類が変わり、持ち主の別の鍵の行と全体の行も正しく扱う", async () => {
    const { db, sql } = await ctx();
    const { addCustomerListEntry } = await import("@/lib/db/customer-lists");
    await db.execute(sql`INSERT INTO customer_lists (api_key_id, wallet, list_type) VALUES
      (${otherKeyId}::uuid, ${W}, 'blacklist'), (${keyId}::uuid, ${W}, 'blacklist'), (NULL, ${W}, 'blacklist'), (${keyId}::uuid, ${W2}, 'whitelist')`);
    const entry = await addCustomerListEntry({ apiKeyId: keyId, wallet: W.toUpperCase().replace("0X", "0x"), listType: "whitelist" });
    assert.equal(entry.listType, "whitelist");
    assert.ok(entry.createdAt instanceof Date && !Number.isNaN(entry.createdAt.getTime()));
    assert.deepEqual((await rowsNow()).map(({ k, wallet, t }) => ({ k, wallet, t })).sort((a, b) => `${a.wallet}${a.k}`.localeCompare(`${b.wallet}${b.k}`)), [
      { k: keyId, wallet: W, t: "whitelist" },
      { k: null, wallet: W, t: "blacklist" },
      { k: keyId, wallet: W2, t: "whitelist" },
    ].sort((a, b) => `${a.wallet}${a.k}`.localeCompare(`${b.wallet}${b.k}`)));
  });

  test("CSV は保存できなかった行を分けて返し、1 件も保存できなければ 503", async () => {
    await failSavesOf(W);
    const part = await call("PUT", { csv: `wallet,list_type\n${W},blacklist\n${W2},blacklist\n` });
    assert.equal(part.status, 200);
    assert.equal(part.body.imported, 1);
    assert.equal(part.body.not_saved, 1);
    assert.equal((part.body.not_saved_lines as number[]).length, 1);
    assert.deepEqual((await rowsNow()).map((r) => r.wallet), [W2]);
    const none = await call("PUT", { csv: `wallet,list_type\n${W},blacklist\n` });
    assert.equal(none.status, 503);
    assert.equal(none.body.error, "list_entry_not_saved");
    assert.deepEqual(none.body.not_saved_lines, [2]);
    assert.deepEqual(none.body.skipped_lines, [2]);
  });

  test("運営の全体の名簿も、保存できなければ 503 で元の登録が残る", async () => {
    const { db, sql } = await ctx();
    await db.execute(sql`INSERT INTO customer_lists (api_key_id, wallet, list_type) VALUES (NULL, ${W}, 'blacklist')`);
    const kept = await rowsNow();
    await failSavesOf(W);
    const { POST } = await import("@/app/api/admin/global-lists/route");
    const res = await POST(
      new NextRequest("http://localhost/api/admin/global-lists", {
        method: "POST",
        headers: { authorization: "Bearer list-save-test-admin", "content-type": "application/json", "x-real-ip": "203.0.113.9" },
        body: JSON.stringify({ wallet: W, listType: "blacklist", reason: "test" }),
      }),
    );
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { error: string }).error, "list_entry_not_saved");
    assert.deepEqual(await rowsNow(), kept);
  });

  test("同時の登録に当たったら 1 回だけやり直し、続けて当たれば 409", async () => {
    await conflictFirst(1);
    const saved = await call("POST", { wallet: W, listType: "blacklist" });
    assert.equal(saved.status, 201);
    assert.deepEqual((await rowsNow()).map((r) => [r.wallet, r.t]), [[W, "blacklist"]]);
    await allowSaves();
    await conflictFirst(2);
    const refused = await call("POST", { wallet: W2, listType: "blacklist" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "duplicate_list_entry");
  });

  test("保存できた登録は、キャッシュの掃除が失敗しても 201", async () => {
    await failWritesTo("cache_epochs");
    assert.equal((await call("POST", { wallet: W, listType: "blacklist" })).status, 201);
    assert.deepEqual((await rowsNow()).map((r) => r.wallet), [W]);
  });

  test("全体の名簿は、公開ログを書けない 503 でもスコアのキャッシュを掃除する", async () => {
    const { db, sql } = await ctx();
    const { getCacheEpoch } = await import("@/lib/scoring/cache-epoch");
    await db.execute(sql`DELETE FROM cache_epochs WHERE scope = ${W}`);
    const before = await getCacheEpoch(W);
    await failWritesTo("operator_overrides");
    const { POST } = await import("@/app/api/admin/global-lists/route");
    const res = await POST(
      new NextRequest("http://localhost/api/admin/global-lists", {
        method: "POST",
        headers: { authorization: "Bearer list-save-test-admin", "content-type": "application/json", "x-real-ip": "203.0.113.9" },
        body: JSON.stringify({ wallet: W, listType: "blacklist", reason: "test" }),
      }),
    );
    assert.equal(res.status, 503);
    assert.ok((await getCacheEpoch(W)) > before);
  });
}
