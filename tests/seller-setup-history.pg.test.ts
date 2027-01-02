// S11: readSellerSetupHistory (real DB).
// createdb -T tpl0102 setup_gather_1
// TEST_DATABASE_URL=postgres://localhost/setup_gather_1 npx tsx --test --test-concurrency=1 --test-force-exit tests/seller-setup-history.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { gatherSellerSetup } from "@/lib/seller-setup/gather";
import { canonicalUrl, endpointHash, resourceId } from "@/lib/ids/canonical";
import { changedAt, readSellerSetupHistory, seenIn } from "@/lib/seller-setup/history";
import type { Offer } from "@/lib/seller-setup/plan";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller setup history (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const CHAIN = "eip155:8453";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const PAY = "0x00000000000000000000000000000000000000a1";
  const URL = "https://history-gather.example/v1?k=1";
  const METHOD = "POST";

  const offerA: Offer = { network: CHAIN, asset: USDC, pay_to: PAY, amount: "5000" };
  const offerB: Offer = { network: CHAIN, asset: USDC, pay_to: PAY, amount: "6000" };

  const metaOffered = (offers: Offer[]) => ({
    offered: offers.map((o) => ({ amount: o.amount, asset: o.asset, network: o.network, payTo: o.pay_to })),
  });
  const metaMatched = (o: Offer) => ({
    matched: { amount: o.amount, asset: o.asset, network: o.network, payTo: o.pay_to },
  });

  async function truncate() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(
      sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases RESTART IDENTITY CASCADE`,
    );
  }

  async function insertEndpoint(url: string, method: string, source = "cdp_bazaar") {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { randomUUID } = await import("node:crypto");
    const id = randomUUID();
    const c = canonicalUrl(url)!.url;
    await getDb()!.insert(schema.x402Endpoints).values({
      id,
      resourceKey: resourceId(method, url),
      resourceUrl: url,
      canonicalUrl: c,
      resourceId: resourceId(method, url),
      endpointHash: endpointHash(url),
      method,
      network: CHAIN,
      payTo: PAY,
      source,
      status: "active",
    });
    return id;
  }

  test("delivered purchase, blind row, query sibling, method row, A→B→A changed_at, empty, purchase without L0", async () => {
    await truncate();
    const endpointId = await insertEndpoint(URL, METHOD);
    const otherQuery = await insertEndpoint("https://history-gather.example/v1?k=2", METHOD);
    const otherMethod = await insertEndpoint(URL, "GET");
    const schema = await import("@/lib/db/schema");
    const db = (await import("@/lib/db/client")).getDb()!;

    const t0 = new Date("2027-01-01T00:00:00.000Z");
    const t1 = new Date("2027-01-01T00:00:00.001Z");
    const t2 = new Date("2027-01-01T00:00:00.002Z");
    const t3 = new Date("2027-01-01T00:00:00.003Z");
    const t4 = new Date("2027-01-01T00:00:00.004Z");

    await db.insert(schema.x402L0Probes).values([
      { endpointId, method: METHOD, verdict: "pass", probedAt: t0, rawResponseMeta: metaOffered([offerB]) },
      { endpointId, method: METHOD, verdict: "pass", probedAt: t1, rawResponseMeta: metaOffered([offerA]) },
      { endpointId, method: METHOD, verdict: "pass", probedAt: t2, rawResponseMeta: metaOffered([offerB]) },
      { endpointId, method: METHOD, verdict: "pass", probedAt: t3, rawResponseMeta: metaOffered([offerA]) },
    ]);

    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId: otherQuery,
        status: "settled",
        network: CHAIN,
        asset: USDC,
        payTo: PAY,
        spentUnits: "1",
        amountUnits: "1",
        attemptedAt: new Date("2027-06-01T00:00:00.000Z"),
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "aa".repeat(32),
        authNonce: "n1",
      },
      {
        endpointId: otherMethod,
        status: "settled",
        network: CHAIN,
        asset: USDC,
        payTo: PAY,
        spentUnits: "1",
        amountUnits: "1",
        attemptedAt: new Date("2027-06-01T00:00:00.000Z"),
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "bb".repeat(32),
        authNonce: "n2",
      },
      {
        endpointId,
        status: "settled",
        network: CHAIN,
        asset: USDC,
        payTo: PAY,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: t2,
        httpStatusPaid: 500,
        payloadNonEmpty: true,
        txHash: "0x" + "cc".repeat(32),
        authNonce: "n3",
      },
      {
        endpointId,
        status: "settled",
        network: CHAIN,
        asset: USDC,
        payTo: PAY,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: t4,
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0x" + "dd".repeat(32),
        authNonce: "n4",
        challenge402: { x402Version: 2, accepts: [{ amount: offerA.amount, asset: USDC, network: CHAIN, payTo: PAY }] },
      },
      {
        endpointId,
        status: "settled",
        network: CHAIN,
        asset: USDC,
        payTo: PAY,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: new Date("2028-01-01T00:00:00.000Z"),
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        blindUntil: new Date("2099-01-01T00:00:00.000Z"),
        txHash: "0x" + "ee".repeat(32),
        authNonce: "n5",
      },
    ]);

    const hist = await readSellerSetupHistory(URL, METHOD, [offerA]);
    assert.notEqual(hist, "unread");
    if (hist === "unread") return;
    assert.equal(hist.terms_changed_at_ms, t3.getTime());
    const buy = hist.test_buy;
    if (buy === null || buy === "unread") assert.fail("expected a purchase row");
    assert.equal(buy.delivered, true);
    assert.equal(buy.bought_at_ms, t4.getTime());
    assert.equal(buy.pay_to, PAY);

    const none = await readSellerSetupHistory("https://history-gather.example/missing", METHOD, [offerA]);
    assert.notEqual(none, "unread");
    if (none === "unread") return;
    assert.equal(none.test_buy, null);
    assert.equal(none.terms_changed_at_ms, null);
  });

  test("purchase only without L0 uses challenge for changed_at", async () => {
    await truncate();
    const endpointId = await insertEndpoint(URL, METHOD);
    const schema = await import("@/lib/db/schema");
    const db = (await import("@/lib/db/client")).getDb()!;
    const at = new Date("2027-02-01T00:00:00.000Z");
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      network: CHAIN,
      asset: USDC,
      payTo: PAY,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt: at,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: "0x" + "ff".repeat(32),
      authNonce: "solo",
      challenge402: { x402Version: 2, accepts: [{ amount: offerA.amount, asset: USDC, network: CHAIN, payTo: PAY }] },
    });
    const hist = await readSellerSetupHistory(URL, METHOD, [offerA]);
    assert.notEqual(hist, "unread");
    if (hist === "unread") return;
    assert.equal(hist.terms_changed_at_ms, at.getTime() - 1);
    // The purchase saw these offers itself, so it counts as a purchase of them.
    const r = await gatherSellerSetup({ url: URL, method: METHOD }, {
      readTerms: async () => ({ problems: [], offers: [offerA] }), readHistory: readSellerSetupHistory,
      readRegistration: async () => "not_open", receiptsOpen: () => false, readReceipts: async () => "unread",
      invoicesOpen: () => false, readInvoicePage: async () => "unread", nowMs: () => at.getTime() + 1000,
    });
    assert.ok(r.ok && r.plan.ok);
    assert.deepEqual(r.plan.next, { done: true });
  });

  const probe = (endpointId: string, ms: number, rawResponseMeta: Record<string, unknown>) =>
    ({ endpointId, method: METHOD, verdict: "pass", probedAt: new Date(T0 + ms), rawResponseMeta });
  const buy = (endpointId: string, ms: number, over: Record<string, unknown> = {}) => ({
    endpointId, status: "settled", network: CHAIN, asset: USDC, payTo: PAY, spentUnits: "5000", amountUnits: "5000",
    attemptedAt: new Date(T0 + ms), httpStatusPaid: 200, payloadNonEmpty: true, txHash: `0x${String(ms).padStart(64, "0")}`, authNonce: `b${ms}`, ...over,
  });
  const T0 = Date.parse("2027-01-10T00:00:00.000Z");
  const insert = async (probes: ReturnType<typeof probe>[], buys: ReturnType<typeof buy>[]) => {
    const schema = await import("@/lib/db/schema");
    const db = (await import("@/lib/db/client")).getDb()!;
    if (probes.length) await db.insert(schema.x402L0Probes).values(probes);
    if (buys.length) await db.insert(schema.x402L1Purchases).values(buys as never);
  };
  const read = async (offers: Offer[] | null) => {
    const h = await readSellerSetupHistory(URL, METHOD, offers);
    assert.ok(h !== "unread");
    return h;
  };

  test("both rows of one URL count, also when its wallet changed", async () => {
    await truncate();
    const [old, now] = [await insertEndpoint(URL, METHOD), await insertEndpoint(URL, METHOD, "vet402_delivery_ledger")];
    const moved = { ...offerA, pay_to: "0x00000000000000000000000000000000000000b2" };
    await insert([probe(old, 10, metaMatched(offerA)), probe(now, 20, metaMatched(moved))], [buy(old, 15), buy(now, 30, { payTo: moved.pay_to })]);
    const h = await read([moved]);
    assert.equal(h.terms_changed_at_ms, T0 + 20);
    assert.ok(h.test_buy !== null && h.test_buy !== "unread");
    assert.deepEqual([h.test_buy.pay_to, h.test_buy.bought_at_ms], [moved.pay_to, T0 + 30]);
    assert.equal((await read([offerA])).terms_changed_at_ms, null, "the newest record shows another wallet");
  });

  test("the last purchase skips rows that were never signed or are not settled yet", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    await insert([], [
      buy(id, 1),
      buy(id, 2, { status: "no_eligible_accept", network: null, asset: null, payTo: null, spentUnits: "0", httpStatusPaid: null, payloadNonEmpty: null, txHash: null, authNonce: null }),
      ...["settle_claimed", "settle_claimed_unverifiable", "payto_operator_self"].map((status, i) => buy(id, 3 + i, { status })),
    ]);
    const h = await read([offerA]);
    assert.ok(h.test_buy !== null && h.test_buy !== "unread");
    assert.deepEqual([h.test_buy.delivered, h.test_buy.bought_at_ms], [true, T0 + 1]);
    await insert([], [buy(id, 9, { status: "settle_failed", httpStatusPaid: 402 })]);
    const failed = await read([offerA]);
    assert.ok(failed.test_buy !== null && failed.test_buy !== "unread");
    assert.deepEqual([failed.test_buy.delivered, failed.test_buy.bought_at_ms], [false, T0 + 9]);
  });

  test("a purchase row that lacks a wallet is unread and not missing", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    await insert([], [buy(id, 1, { payTo: null })]);
    assert.equal((await read([offerA])).test_buy, "unread");
  });

  test("a hidden purchase changes nothing in the answer", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    await insert([probe(id, 1, metaMatched(offerA))], []);
    const before = await read([offerA]);
    await insert([], [buy(id, 5, { blindUntil: new Date("2099-01-01T00:00:00Z"), challenge402: { accepts: [{ amount: "6000", asset: USDC, network: CHAIN, payTo: PAY }] } })]);
    assert.deepEqual(await read([offerA]), before);
  });

  test("one matched option does not stand for a 402 with several", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    await insert([probe(id, 1, metaMatched(offerA)), probe(id, 2, { matched: null })], []);
    assert.equal((await read([offerA])).terms_changed_at_ms, T0 + 1);
    assert.equal((await read([offerA, offerB])).terms_changed_at_ms, null);
    await insert([], [buy(id, 3, { challenge402: { accepts: [offerB, offerA].map((o) => ({ maxAmountRequired: o.amount, asset: USDC.toUpperCase().replace("0X", "0x"), network: "base", payTo: PAY })) } })]);
    await insert([probe(id, 9, metaMatched(offerA))], []);
    assert.equal((await read([offerA, offerB])).terms_changed_at_ms, T0 + 2, "the later probe of one option does not reset it");
  });

  test("a probe list of four may be cut, and a shorter one is whole", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    const five = ["1", "2", "3", "4", "5"].map((amount) => ({ ...offerA, amount }));
    await insert([], [buy(id, 1, { challenge402: { accepts: five.map((o) => ({ amount: o.amount, asset: USDC, network: CHAIN, payTo: PAY })) } })]);
    await insert([probe(id, 5, metaOffered(five.slice(0, 4)))], []);
    assert.equal((await read(five)).terms_changed_at_ms, T0);
    await insert([probe(id, 6, metaOffered(five.slice(0, 3)))], []);
    assert.equal((await read(five)).terms_changed_at_ms, null);
  });

  test("a long record still finds the first time of the offers", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    await insert([probe(id, 0, metaMatched(offerB)), ...Array.from({ length: 401 }, (_, i) => probe(id, 10 + i, metaMatched(offerA)))], []);
    assert.equal((await read([offerA])).terms_changed_at_ms, T0 + 10);
    await truncate();
    const id2 = await insertEndpoint(URL, METHOD);
    const accepts = [{ amount: offerA.amount, asset: USDC, network: CHAIN, payTo: PAY }];
    await insert([], Array.from({ length: 101 }, (_, i) => buy(id2, 10 + i, { challenge402: { accepts } })));
    assert.equal((await read([offerA])).terms_changed_at_ms, T0 + 9);
  });

  test("four listed options that equal the offers now do not prove there was no fifth", async () => {
    await truncate();
    const id = await insertEndpoint(URL, METHOD);
    const four = ["1", "2", "3", "4"].map((amount) => ({ ...offerA, amount }));
    await insert([probe(id, 5, metaOffered(four))], []);
    assert.equal((await read(four)).terms_changed_at_ms, null);
  });

  test("seenIn and changedAt", () => {
    const row = (o: Offer) => ({ amount: o.amount, asset: o.asset, network: o.network, payTo: o.pay_to });
    const key = (o: Offer) => JSON.stringify([o.network, o.asset, o.pay_to, o.amount]);
    const [A, AB] = [new Set([key(offerA)]), new Set([key(offerA), key(offerB)])];
    assert.equal(seenIn([row(offerA)], A, false), "same");
    assert.equal(seenIn([row(offerA)], AB, false), "other");
    assert.equal(seenIn([row(offerA)], AB, true), "unknown");
    assert.equal(seenIn([row(offerA)], A, true), "unknown");
    assert.equal(seenIn([row(offerA), row(offerB)], A, true), "other");
    assert.equal(seenIn([row(offerA), { ...row(offerA), amount: undefined }], A, false), "unknown");
    for (const v of [null, undefined, {}, "x", [], [null]]) assert.equal(seenIn(v, A, false), "unknown");
    assert.equal(changedAt([]), null);
    for (const order of [["same", "other"], ["other", "same"]] as const) {
      assert.equal(changedAt(order.map((seen) => ({ at_ms: 5, seen }))), null, "one moment, two answers");
    }
    assert.equal(changedAt([{ at_ms: 3, seen: "same" }, { at_ms: 1, seen: "same" }, { at_ms: 2, seen: "unknown" }]), 1);
    assert.equal(changedAt([{ at_ms: 1, seen: "same" }, { at_ms: 2, seen: "other" }]), null);
    assert.equal(changedAt([{ at_ms: 1, seen: "same" }, { at_ms: 2, seen: "other" }, { at_ms: 3, seen: "same" }]), 3);
  });
}
