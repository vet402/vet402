// 売り手枠の画面「A re-measure request for that host is taken ahead of other re-measure requests, …」を実装が守る
// （2026-12-14 監査 中4）。フォームの申し込み（waitlist_entries の seller_retest）も、手書きの依頼も、
// 枠のある host の分が他の依頼より先に、1 回の上限（SELLER_RETEST_MAX_PER_RUN）の中で並ぶ。
// TEST_DATABASE_URL が要る。シェルには DATABASE_URL を置かない。このファイルの中だけで代入する。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";

const TEST_DB = process.env.TEST_DATABASE_URL;
const PLAN = "planretest.example";
const PLAN_NO_LISTING = "planbare.example";
const NO_PLAN = "noplan.example";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x1234567890abcdef1234567890abcdef12345678";

test("l1-runner feeds the form requests for plan hosts into the seller lane with the plan hosts as priority", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(src, /sellerPlanWaitlistRetestRequests\(db, sellerPlanHosts, handSellerCatalog, MAX_PER_PURCHASE_UNITS, completedSeller\)/);
  assert.match(src, /sellerPlanWeeklyRetestRequests\(/);
  assert.match(src, /const sellerCatalog = \[\.\.\.handSellerCatalog, \.\.\.planWaitlistRequests, \.\.\.planWeeklyRequests\];/);
  assert.match(src, /pendingSellerRetestRequests\(\s*sellerCatalog,[\s\S]{0,200}sellerPlanHosts,\s*\)/);
  const page = readFileSync(join(process.cwd(), "src/app/sellers/plan/page.tsx"), "utf8");
  assert.match(page, /A re-measure request for that host is taken ahead of other re-measure requests, one request per host in each/);
  assert.match(page, /for at most \{SELLER_PLAN_PRIORITY_SLOTS_PER_RUN\} plan hosts in each run/);
});

if (!TEST_DB) {
  test("seller plan waitlist retest pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let releaseLock: (() => Promise<void>) | null = null;
  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
  });
  after(async () => {
    await releaseLock?.();
  });

  test("a form request for a plan host is bought ahead of the others, once, from its cheapest eligible listing", async () => {
    execFileSync(
      "psql",
      [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql")],
      { stdio: "pipe" },
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { sellerPlanWaitlistRetestRequests } = await import("@/lib/observatory/seller-plan-retest-waitlist");
    const { pendingSellerRetestRequests, SELLER_RETEST_MAX_PER_RUN } = await import("@/lib/observatory/seller-retest");
    const { activeSellerPlanHosts } = await import("@/lib/billing/seller-plan-hosts");
    const { packWaitlistNote } = await import("@/lib/waitlist/input");
    const db = getDb();
    assert.ok(db);

    const hosts = [PLAN, PLAN_NO_LISTING, NO_PLAN];
    try {
      await db.execute(sql`DELETE FROM waitlist_entries WHERE email LIKE '%@retest-waitlist.test'`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_waitlist_test'`);
      await db.execute(sql`DELETE FROM seller_plan_grants WHERE host IN (${PLAN}, ${PLAN_NO_LISTING}, ${NO_PLAN})`);

      for (const [i, host] of hosts.entries()) {
        await db.execute(sql`
          INSERT INTO waitlist_entries (email, interest, note)
          VALUES (${`s${i}@retest-waitlist.test`}, 'seller_retest', ${packWaitlistNote(host, "please re-measure")})
        `);
      }
      // seller_plan の申し込み（測り直しではない）は買わない。
      await db.execute(sql`
        INSERT INTO waitlist_entries (email, interest, note)
        VALUES ('plan@retest-waitlist.test', 'seller_plan', ${packWaitlistNote(PLAN, null)})
      `);
      for (const host of [PLAN, PLAN_NO_LISTING]) {
        await db.execute(sql`
          INSERT INTO seller_plan_grants (host, period_end, payer, tier, amount_atomic)
          VALUES (${host}, now() + interval '30 days', '0x2222222222222222222222222222222222222222', '29', 29000000)
        `);
      }
      const endpoint = async (key: string, price: string, extra: { method?: string; network?: string; asset?: string } = {}) =>
        db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
          VALUES (${key}, ${`https://${key}`}, 'seller_plan_waitlist_test', ${extra.method ?? "GET"},
                  ${extra.network ?? "eip155:8453"}, ${PAY_TO}, ${price}, ${extra.asset ?? USDC})
        `);
      await endpoint(`${PLAN}/expensive`, "9000");
      await endpoint(`${PLAN}/cheap`, "3000");
      await endpoint(`${PLAN}/post-cheaper`, "1000", { method: "POST" });
      await endpoint(`${PLAN}/other-chain`, "500", { network: "eip155:42220" });
      await endpoint(`${PLAN}/over-cap`, "999999999999");
      await endpoint(`${PLAN_NO_LISTING}/post-only`, "1000", { method: "POST" });
      await endpoint(`${NO_PLAN}/cheap`, "1000");

      const planHosts = await activeSellerPlanHosts(db);
      assert.equal(planHosts.has(PLAN), true);
      const fromForm = await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n);
      assert.equal(fromForm.length, 1, JSON.stringify(fromForm));
      const req = fromForm[0]!;
      assert.equal(req.sellerDomain, PLAN);
      assert.equal(req.url, `https://${PLAN}/cheap`);
      assert.equal(req.amountUnits, "3000");
      assert.equal(req.payTo, PAY_TO);
      assert.equal(req.network, "eip155:8453");
      assert.equal(req.method, "GET");
      assert.equal(req.requestedBy, "seller");
      // id は host と枠の期間（grant の updated_at）で決まる（申し込みやメールの数に依らない・再監査 新1）。
      assert.match(req.id, new RegExp(`^plan-waitlist:${PLAN.replace(".", "\\.")}:[0-9]+$`));

      // 新1: 同じ host に別々のメールで 20 件申し込んでも、依頼は 1 件（id も 1 つ）。
      for (let i = 0; i < 20; i++) {
        await db.execute(sql`
          INSERT INTO waitlist_entries (email, interest, note)
          VALUES (${`flood${i}@retest-waitlist.test`}, 'seller_retest', ${packWaitlistNote(PLAN, null)})
        `);
      }
      const flooded = await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n);
      assert.equal(new Set(flooded.map((r) => r.id)).size, 1);
      assert.equal(flooded[0]?.id, req.id);
      // 買い終わった期間の分は、申し込みが増えても読まない。
      assert.equal((await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n, new Set([req.id]))).length, 0);
      // 同じ期間の中で grant の他の列（updated_at・payer・tier・amount_atomic・granted_at）を書き換えても、id は変わらず 2 回目を買わない。
      await db.execute(sql`
        UPDATE seller_plan_grants
        SET updated_at = now() + interval '5 days', granted_at = now() - interval '3 days',
            payer = '0x4444444444444444444444444444444444444444', tier = '99', amount_atomic = 99000000
        WHERE host = ${PLAN}
      `);
      const touched = await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n);
      assert.deepEqual(touched.map((r) => r.id), [req.id]);
      assert.equal((await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n, new Set([req.id]))).length, 0);
      // 払って延ばす（period_end が動く = 次の期間）と、その期間に 1 回だけ買える。
      await db.execute(sql`UPDATE seller_plan_grants SET period_end = period_end + interval '30 days' WHERE host = ${PLAN}`);
      const renewed = await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n, new Set([req.id]));
      assert.equal(renewed.length, 1);
      assert.notEqual(renewed[0]?.id, req.id);
      assert.equal((await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n, new Set([req.id, renewed[0]!.id]))).length, 0);
      req.id = renewed[0]!.id;

      // 手書きの依頼が 12 件（枠の無い host）あっても、フォームの申し込みが 1 回の上限の中で先頭に来る。
      const hand = Array.from({ length: 12 }, (_, i) => ({
        id: `hand-${i}`,
        requestedOn: "2026-12-01",
        sellerDomain: `hand${i}.example`,
        url: `https://hand${i}.example/x`,
        method: "GET" as const,
        network: "eip155:8453",
        payTo: PAY_TO,
        expiresOn: "2099-01-01",
      }));
      const today = new Date().toISOString().slice(0, 10);
      const picked = pendingSellerRetestRequests([...hand, ...fromForm], new Set(), today, new Set(), SELLER_RETEST_MAX_PER_RUN, planHosts);
      assert.equal(picked.length, SELLER_RETEST_MAX_PER_RUN);
      assert.equal(picked[0]?.id, req.id);
      // 買い終わった申し込みは 2 回目を買わない（完了の印は台帳の sellerRequestId）。
      const again = pendingSellerRetestRequests([...hand, ...fromForm], new Set([req.id]), today, new Set(), SELLER_RETEST_MAX_PER_RUN, planHosts);
      assert.equal(again.some((item) => item.id === req.id), false);
      // 手書きの依頼に同じ host が申し込みの日以降に足されていれば、フォームの分は足さない（同じ申し込みで 2 回買わない）。
      const handled = await sellerPlanWaitlistRetestRequests(
        db,
        planHosts,
        [{ ...hand[0]!, id: "hand-plan", sellerDomain: PLAN, requestedOn: "2099-01-01" }],
        1_000_000n,
      );
      assert.equal(handled.length, 0);
      // 新1: 枠の host が 8 つあっても、1 回の上限の半分までしか先頭を取らず、手書きの依頼も同じ回に入る。
      const manyPlan = Array.from({ length: 8 }, (_, i) => ({ ...hand[0]!, id: `plan-${i}`, sellerDomain: `p${i}.example` }));
      const manyHosts = new Set(manyPlan.map((r) => r.sellerDomain));
      const fair = pendingSellerRetestRequests([...hand, ...manyPlan], new Set(), today, new Set(), Number.MAX_SAFE_INTEGER, manyHosts).slice(
        0,
        SELLER_RETEST_MAX_PER_RUN,
      );
      assert.equal(fair.filter((r) => manyHosts.has(r.sellerDomain)).length, Math.ceil(SELLER_RETEST_MAX_PER_RUN / 2));
      assert.ok(fair.filter((r) => r.id.startsWith("hand-")).length >= SELLER_RETEST_MAX_PER_RUN / 2);
      assert.deepEqual(
        fair.slice(0, 5).map((r) => r.id),
        ["plan-0", "plan-1", "plan-2", "plan-3", "plan-4"],
      );

      // 新2: 枠の無い host の古い申し込みが 600 件あっても、枠の host の新しい申し込みを拾う。
      await db.execute(sql`DELETE FROM waitlist_entries WHERE email LIKE '%@retest-waitlist.test'`);
      await db.execute(sql`
        INSERT INTO waitlist_entries (email, interest, note, created_at)
        SELECT 'old' || g || '@retest-waitlist.test', 'seller_retest', ${packWaitlistNote(NO_PLAN, null)}, now() - interval '2 days'
        FROM generate_series(1, 600) g
      `);
      await db.execute(sql`
        INSERT INTO waitlist_entries (email, interest, note)
        VALUES ('late@retest-waitlist.test', 'seller_retest', ${packWaitlistNote(PLAN, null)})
      `);
      const late = await sellerPlanWaitlistRetestRequests(db, planHosts, [], 1_000_000n);
      assert.deepEqual(late.map((r) => r.sellerDomain), [PLAN]);

      // 枠が切れたら足さない。
      await db.execute(sql`UPDATE seller_plan_grants SET period_end = now() - interval '1 second' WHERE host = ${PLAN}`);
      const expired = await sellerPlanWaitlistRetestRequests(db, await activeSellerPlanHosts(db), [], 1_000_000n);
      assert.equal(expired.length, 0);
    } finally {
      await db.execute(sql`DELETE FROM waitlist_entries WHERE email LIKE '%@retest-waitlist.test'`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_waitlist_test'`);
      await db.execute(sql`DELETE FROM seller_plan_grants WHERE host IN (${PLAN}, ${PLAN_NO_LISTING}, ${NO_PLAN})`);
    }
  });
}
