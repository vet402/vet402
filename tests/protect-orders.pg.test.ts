// TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit tests/protect-orders.pg.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, before, beforeEach, describe } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FLAG = "PROTECT_OUTCOMES_PUBLIC_ENABLED";

if (!TEST_DB) {
  test("protect-orders pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  describe("protect-orders pg", async () => {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  // The output schema reads the switch once, when it loads.
  process.env[FLAG] = "true";
  const HOST = "protect-orders-pg.example";
  const TX = `0x${"aa".repeat(32)}`;
  const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

  const { getDb } = await import("@/lib/db/client");
  const { verifiedEmptyAffiliatedListsState } = await import("@/lib/protect/affiliated-lists");
  const { __setAffiliatedCacheForTests, __resetAffiliatedCacheForTests } = await import("@/lib/protect/request-evidence");
  const { loadProtectOrdersForHost } = await import("@/lib/protect-orders/load");
  const { SELLER_ORDERS_MAX, loadSellerProtectOutcomes } = await import("@/lib/protect-orders/outcomes-load");
  const { default: SellerProtectOrdersSection } = await import("@/components/site/sellers/SellerProtectOrdersSection");
  const { checkEndpoint } = await import("@/lib/mcp/tools");
  const { checkEndpointOutput } = await import("@/lib/mcp/schemas");
  const { buildSellerBoard } = await import("@/lib/sellers/board");
  const { rowsOf } = await import("@/lib/settlements/upsert");
  const db = getDb()!;

  type Over = { n: number; item?: number; verdict?: "pass" | "fail"; codes?: string[]; capture?: boolean; void?: boolean; payer?: string; origin?: string; lane?: string; chain?: string; daysAgo?: number; affiliated?: boolean };
  async function insert(o: Over) {
    const raw = await db.execute(sql`
      INSERT INTO protect_outcomes (type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin,
        amount, verdict, reason_codes, capture_tx_hash, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs)
      VALUES ('protect_outcome.v1', gen_random_uuid()::text, ${hash(o.n)}, ${o.item ?? null}, 0, ${o.lane ?? "lite"}, ${o.chain ?? "eip155:8453"},
        '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '0x3333333333333333333333333333333333333333', ${o.origin ?? `${HOST}/item`},
        '1000', ${o.verdict ?? "pass"}, ${JSON.stringify(o.codes ?? [])}::jsonb, ${o.capture ? TX : null}, ${o.void ? TX : null},
        now() - make_interval(days => ${o.daysAgo ?? 1}), ${o.affiliated ?? false}, 'test', '0x00', '{}')
      RETURNING id::text AS id`);
    if (o.payer) {
      const id = rowsOf<{ id: string }>(raw)[0]!.id;
      await db.execute(sql`INSERT INTO protect_outcome_payers_internal (outcome_id, payer_key, resolution) VALUES (${id}::uuid, ${o.payer}, 'tier1_tx')`);
    }
  }
  /** One released order (payer a) and one returned order (payer b), each as its two real rows. */
  async function seedTwoOrders() {
    await insert({ n: 1, item: 0, codes: ["pass_seller_sig"] });
    await insert({ n: 1, capture: true, payer: "a" });
    await insert({ n: 2, item: 0, verdict: "fail", codes: ["rule_violation:Any_text"], origin: `https://${HOST.toUpperCase()}/other` });
    await insert({ n: 2, verdict: "fail", void: true, payer: "b" });
  }
  const deps = {
    sellerPage: { board: async () => buildSellerBoard([], [], new Date().toISOString()), detail: async () => null, purchasedHosts: async () => [], otherChains: async () => null },
    hostExtras: async () => ({ fetchedAt: "2026-12-01T00:00:00.000Z", listings: [], purchases: [] }),
  } as unknown as Parameters<typeof checkEndpoint>[0];

  before(async () => {
    await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql/2026-12-18-protect-outcomes.sql"), "utf8")));
  });
  beforeEach(async () => {
    process.env[FLAG] = "true";
    __setAffiliatedCacheForTests(verifiedEmptyAffiliatedListsState());
    await db.execute(sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes`);
  });
  after(() => {
    delete process.env[FLAG];
    __resetAffiliatedCacheForTests();
  });

  test("the stored rows become one line per order, on the page and in the tool", async () => {
    await seedTwoOrders();
    const orders = await loadProtectOrdersForHost(HOST);
    assert.deepEqual([orders?.released, orders?.returned, orders?.payers, orders?.returned_reasons], [1, 1, 2, { rule_violation: 1 }]);

    const html = renderToStaticMarkup((await SellerProtectOrdersSection({ host: HOST }))!);
    assert.match(html, /released 1 order to this seller and returned 1 order to the payer\. They came from 2 payers\./);
    assert.match(html, /vet402 has not checked who the payers are\./);

    const out = await checkEndpoint(deps, { url: `https://${HOST}/item` });
    assert.notEqual(out, "invalid_host");
    if (out === "invalid_host") return;
    assert.deepEqual(checkEndpointOutput.parse(out).protect_orders, orders);
    assert.doesNotMatch(JSON.stringify(out) + html, /Any_text/);
  });

  test("off: the tool answers without the field", async () => {
    await seedTwoOrders();
    delete process.env[FLAG];
    const out = await checkEndpoint(deps, { url: `https://${HOST}/item` });
    assert.ok(typeof out === "object" && !("protect_orders" in out));
  });

  test("other hosts, http, other ports and rows past the read window are not read", async () => {
    for (const origin of [`http://${HOST}/x`, `https://${HOST}:8443/x`, `sub.${HOST}/x`, `${HOST}.evil.example/x`, `other.example/${HOST}/x`]) await insert({ n: 1, capture: true, origin });
    await insert({ n: 2, capture: true, daysAgo: 41 });
    assert.deepEqual((await loadSellerProtectOutcomes(HOST, new Date()))?.rows, []);
    assert.equal(await loadProtectOrdersForHost(HOST), null);
  });

  test("the default port counts, and an order is read whole however old or marked its other row is", async () => {
    await insert({ n: 1, capture: true, payer: "a", origin: `https://${HOST}:443/item` });
    await insert({ n: 2, item: 0, verdict: "fail", codes: ["rule_violation:Any_text"], daysAgo: 45 });
    await insert({ n: 2, verdict: "fail", void: true, payer: "b" });
    await insert({ n: 3, item: 0, affiliated: true, daysAgo: 45 });
    await insert({ n: 3, capture: true, payer: "c" });
    await insert({ n: 4, item: 0, affiliated: true, lane: "anvil", origin: "elsewhere.example" });
    await insert({ n: 4, capture: true, payer: "d" });
    const orders = await loadProtectOrdersForHost(HOST);
    assert.deepEqual([orders?.released, orders?.returned, orders?.payers, orders?.returned_reasons], [1, 1, 2, { rule_violation: 1 }]);
  });

  /** Settled orders like the first row, each with its own hash. */
  const copies = (count: number) => db.execute(sql`
    INSERT INTO protect_outcomes (type, idempotency_key, payment_info_hash, item_index, batch_id, lane, chain, token, receiver, origin, amount, verdict, reason_codes, capture_tx_hash, decided_at, affiliated, key_id, signature, body_jcs)
    SELECT type, gen_random_uuid()::text, 'x' || gen_random_uuid(), item_index, batch_id, lane, chain, token, receiver, origin, amount, verdict, reason_codes, capture_tx_hash, decided_at, affiliated, key_id, signature, body_jcs
    FROM (SELECT * FROM protect_outcomes LIMIT 1) one, generate_series(1, ${count}::int)`);

  test("every origin form the totals accept is loaded, and settlements they leave out do not use up the limit", async () => {
    await insert({ n: 1, capture: true, payer: "a", origin: `https://${HOST}?item=1` });
    await insert({ n: 2, capture: true, payer: "b", origin: `Https://buyer@${HOST}/item` });
    await insert({ n: 3, capture: true, payer: "c", origin: `https://${HOST}:443?item=1` });
    await insert({ n: 4, capture: true, payer: "d", origin: `https://other.example/${HOST}` });
    assert.equal((await loadProtectOrdersForHost(HOST))?.released, 3);
    await db.execute(sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes`);
    await insert({ n: 1, capture: true, chain: "eip155:84532" });
    await copies(SELLER_ORDERS_MAX);
    await insert({ n: 2, capture: true, payer: "a" });
    assert.equal((await loadProtectOrdersForHost(HOST))?.released, 1);
  });

  test("an own-address list that cannot be read shows nothing", async () => {
    await seedTwoOrders();
    __setAffiliatedCacheForTests({ ok: false });
    assert.equal(await loadProtectOrdersForHost(HOST), null);
  });

  test("a host with exactly the most orders is counted in full, and one more shows nothing", async () => {
    await insert({ n: 1, capture: true, payer: "a" });
    await copies(SELLER_ORDERS_MAX - 1);
    assert.equal((await loadProtectOrdersForHost(HOST))?.released, SELLER_ORDERS_MAX);
    await copies(1);
    assert.equal(await loadProtectOrdersForHost(HOST), null);
  });
  });
}
