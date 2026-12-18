// ============================================================
// 売り手の通知の登録が上限の 8 割・上限に届いた鍵を、運営に非公開で 1 回だけ知らせる日次の見張り（2026-12-14）。
//
// 守ること:
//  1. Scale（上限 500）で 399 件 → 知らせ 0。
//  2. 400 件目を addWatch で登録した後の見張り → 知らせ 1 回（id 8 桁・件数・plan・上限だけ）。
//  3. 同じ状態でもう一度 → 知らせ 0。
//  4. 500 件に達した → 段が変わったので 1 回。
//  5. Pro（上限 50）でも同じ規則（39 件で 0・40 件で 1）。
//  6. 知らせの本文（応答・ログ・status）に鍵の値・メール・user_id・鍵 id の全体が無い。
// Run: TEST_DATABASE_URL=postgres:///vet402_alert400_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-watch-cap-watch.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("seller watch cap watch (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "seller-watch-cap-test-pepper";
  process.env.CRON_SECRET = "seller-watch-cap-test-secret";

  test("seller watch cap watch: 8 割で 1 回・同じ段は 1 回・上限で 1 回・秘密を出さない", async (t) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { addWatch } = await import("@/lib/watchlist");
    const schema = await import("@/lib/db/schema");
    const { handleSellerWatchCapCron } = await import("@/app/api/cron/seller-watch-cap/route");
    const { GET: statusGet } = await import("@/app/api/cron/seller-watch-cap/status/route");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, x402_endpoints CASCADE`);
    await db.execute(sql`DELETE FROM indexer_checkpoints WHERE scope LIKE 'seller-watch-cap:%'`);

    const EMAIL = "cap-owner@example.test";
    const [acct] = await db.insert(schema.accounts).values({ email: EMAIL, plan: "scale" }).returning();
    const scaleKey = await createApiKey({ plan: "scale", name: "scale-buyer", userId: acct!.id });
    const proKey = await createApiKey({ plan: "pro", name: "pro-buyer" });

    const seed = (apiKeyId: string, from: number, to: number) =>
      db.execute(sql`
        INSERT INTO watchlist_entries (api_key_id, target_type, target, chain_id, active)
        SELECT ${apiKeyId}::uuid, 'seller', 'seller-' || g || '.example', 8453, true
        FROM generate_series(${from}::int, ${to}::int) g`);
    // 止めた登録は数えない（8 割の判定に入らない）。
    await db.execute(sql`
      INSERT INTO watchlist_entries (api_key_id, target_type, target, chain_id, active)
      SELECT ${scaleKey.id}::uuid, 'seller', 'paused-' || g || '.example', 8453, false
      FROM generate_series(1, 30) g`);

    const outputs: string[] = [];
    const run = async () => {
      const logged: string[] = [];
      const orig = console.log;
      console.log = (...args: unknown[]) => logged.push(args.map(String).join(" "));
      try {
        const req = new Request("http://localhost/api/cron/seller-watch-cap", {
          headers: { authorization: "Bearer seller-watch-cap-test-secret" },
        });
        const res = await handleSellerWatchCapCron(req as never);
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          ok: boolean;
          notices: { key: string; count: number; plan: string; limit: number; stage: number }[];
        };
        const lines = logged.filter((l) => l.includes("cron.seller_watch_cap"));
        outputs.push(JSON.stringify(body), ...lines);
        for (const l of lines) console.error(`[知らせの実物] ${l}`);
        return { notices: body.notices, lines };
      } finally {
        console.log = orig;
      }
    };

    await t.test("Scale の鍵で 399 件 → 知らせ 0", async () => {
      await seed(scaleKey.id, 1, 399);
      const r = await run();
      assert.equal(r.notices.length, 0);
      assert.equal(r.lines.length, 0);
    });

    await t.test("400 件目の登録の後の見張り → 知らせ 1 回（id 8 桁・件数・plan・上限だけ）", async () => {
      process.env.PAID_CHANGE_NOTIFY = "1";
      await db.insert(schema.x402Endpoints).values({
        source: "circle_discovery",
        resourceKey: "seller-400.example/api",
        resourceUrl: "https://seller-400.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xpay400",
      });
      const added = await addWatch({
        apiKeyId: scaleKey.id,
        ownerId: acct!.id,
        plan: "scale",
        targetType: "seller",
        target: "seller-400.example",
      });
      assert.ok("id" in added, JSON.stringify(added));
      const r = await run();
      assert.deepEqual(r.notices, [
        { key: scaleKey.id.replace(/-/g, "").slice(0, 8), count: 400, plan: "scale", limit: 500, stage: 80 },
      ]);
      assert.equal(r.lines.length, 1);
    });

    await t.test("同じ状態でもう一度 → 知らせ 0（重複なし）", async () => {
      const r = await run();
      assert.equal(r.notices.length, 0);
      assert.equal(r.lines.length, 0);
    });

    await t.test("500 件に達した → 段が変わったので 1 回", async () => {
      await seed(scaleKey.id, 401, 500);
      const r = await run();
      assert.equal(r.notices.length, 1);
      assert.equal(r.notices[0]!.count, 500);
      assert.equal(r.notices[0]!.stage, 100);
      assert.equal(r.notices[0]!.limit, 500);
      const again = await run();
      assert.equal(again.notices.length, 0, "上限の段も 1 回だけ");
    });

    await t.test("Pro（上限 50）でも同じ規則: 39 件で 0・40 件で 1・もう一度で 0", async () => {
      await seed(proKey.id, 1, 39);
      assert.equal((await run()).notices.length, 0);
      await seed(proKey.id, 40, 40);
      const r = await run();
      assert.deepEqual(r.notices, [
        { key: proKey.id.replace(/-/g, "").slice(0, 8), count: 40, plan: "pro", limit: 50, stage: 80 },
      ]);
      assert.equal((await run()).notices.length, 0);
    });

    await t.test("知らせの本文（応答・ログ・status）に鍵の値・メール・user_id・鍵 id の全体が無い", async () => {
      const req = new Request("http://localhost/api/cron/seller-watch-cap/status", {
        headers: { authorization: "Bearer seller-watch-cap-test-secret" },
      });
      const res = await statusGet(req as never);
      assert.equal(res.status, 200);
      const status = await res.text();
      outputs.push(status);
      console.error(`[status の実物] ${status}`);
      const all = outputs.join("\n");
      for (const secret of [scaleKey.key, proKey.key, EMAIL, acct!.id, scaleKey.id, proKey.id]) {
        assert.ok(!all.includes(secret), `知らせに出てはいけない値が出た: ${secret.slice(0, 4)}…`);
      }
      assert.ok(all.includes(scaleKey.id.replace(/-/g, "").slice(0, 8)));
    });

    await t.test("CRON_SECRET が無い呼び出しは 403", async () => {
      const res = await handleSellerWatchCapCron(new Request("http://localhost/api/cron/seller-watch-cap") as never);
      assert.equal(res.status, 403);
    });
  });
}
