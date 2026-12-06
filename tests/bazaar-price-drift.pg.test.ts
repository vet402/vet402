// 2026-12-06: /x402/bazaar-price-drift と売り手頁の測り直しの記録を、試験用 DB の行から読む。
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("bazaar price drift (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

  test("drift counts the latest probe per active priced Bazaar listing by amount", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { readBazaarPriceDrift } = await import("@/lib/observatory/bazaar-price-drift");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes`);

    const mk = async (key: string, over: Partial<typeof schema.x402Endpoints.$inferInsert> = {}) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "cdp_bazaar",
          resourceKey: key,
          resourceUrl: `https://${key}`,
          method: "GET",
          network: "base",
          payTo: "0xaaa",
          priceAmount: "10000",
          priceAsset: USDC,
          ...over,
        })
        .returning();
      return ep!;
    };
    const probe = (endpointId: string, at: Date, over: Partial<typeof schema.x402L0Probes.$inferInsert> = {}) =>
      db.insert(schema.x402L0Probes).values({
        endpointId,
        method: "GET",
        verdict: "pass",
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: true,
        priceConsistent: true,
        probedAt: at,
        ...over,
      });
    const meta = (declaredAmount: string, offeredAmount: string, network = "eip155:8453") => ({
      declared: { amount: declaredAmount, asset: USDC, network: "eip155:8453", payTo: "0xaaa" },
      offered: [{ amount: offeredAmount, asset: USDC, network, payTo: "0xaaa" }],
    });

    const now = new Date();
    const old = new Date(now.getTime() - 3 * 86_400_000);

    const same = await mk("same.example/a");
    await probe(same.id, now);
    const higher = await mk("fmf.example/a", { payTo: "0xbbb" });
    // an older pass is superseded by the latest probe
    await probe(higher.id, old);
    await probe(higher.id, now, { verdict: "fail", priceConsistent: false, failReason: "price_mismatch", rawResponseMeta: meta("10000", "20000") });
    const higher2 = await mk("fmf.example/b", { payTo: "0xbbb" });
    await probe(higher2.id, now, { verdict: "fail", priceConsistent: false, failReason: "price_mismatch", rawResponseMeta: meta("10000", "30000") });
    // a lower 402 that a later rule might call a pass still counts as lower, because the amounts are compared
    const lower = await mk("fmf.example/c", { payTo: "0xbbb" });
    await probe(lower.id, now, { verdict: "pass", priceConsistent: true, failReason: null, rawResponseMeta: meta("10000", "5000") });
    const net = await mk("net.example/a");
    await probe(net.id, now, { verdict: "fail", metadataConsistent: false, failReason: "metadata_mismatch", rawResponseMeta: meta("10000", "10000", "eip155:84532") });
    const no402 = await mk("down.example/a");
    await probe(no402.id, now, { verdict: "fail", httpStatus: 200, has402Challenge: false, acceptsValid: null, priceConsistent: null, failReason: "no_402" });
    const timeout = await mk("slow.example/a");
    await probe(timeout.id, now, { verdict: "unverified", httpStatus: null, has402Challenge: null, acceptsValid: null, priceConsistent: null, failReason: "timeout" });
    await mk("new.example/a"); // never probed
    // out of the population
    const delisted = await mk("gone.example/a", { status: "delisted" });
    await probe(delisted.id, now, { verdict: "fail", rawResponseMeta: meta("10000", "1") });
    const circle = await mk("circle.example/a", { source: "circle_discovery" });
    await probe(circle.id, now, { verdict: "fail", rawResponseMeta: meta("10000", "1") });
    const free = await mk("free.example/a", { priceAmount: null });
    await probe(free.id, now);

    const d = await readBazaarPriceDrift(db);
    assert.equal(d.listed, 8);
    assert.equal(d.notProbed, 1);
    assert.equal(d.current.not_read, 1);
    assert.equal(d.current.measured, 6);
    assert.equal(d.current.matches, 1);
    assert.equal(d.current.higher, 2);
    assert.equal(d.current.lower, 1);
    assert.equal(d.current.asset_or_network, 1);
    assert.equal(d.current.no_402, 1);
    assert.ok(d.latestProbeAt);
    assert.deepEqual(
      d.topPayTos.map((p) => [p.payTo, p.host, p.measured, p.higher, p.lower]),
      [
        ["0xbbb", "fmf.example", 3, 2, 1],
        ["0xaaa", "down.example", 3, 0, 0],
      ],
    );
    // this week counts each active listing by its last probe in the week
    const thisWeek = d.weekly[0]!;
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
    assert.equal(thisWeek.weekStart, monday.toISOString().slice(0, 10));
    assert.equal(thisWeek.higher, 2);
    assert.equal(thisWeek.lower, 1);
    assert.ok(d.weekly.length <= 8);
  });

  test("retest outcomes are read by sellerRequestId, newest first", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { readSellerRetestSection } = await import("@/lib/observatory/seller-retest-public");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "seller_retest_request",
        resourceKey: "kristo-intelligence-api.onrender.com/api/v1/signal",
        resourceUrl: "https://kristo-intelligence-api.onrender.com/api/v1/signal",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xb4fcf8ef52b5dc275924aed2bae94fe6cb7fc844",
      })
      .returning();
    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId: ep!.id,
        attemptedAt: new Date("2026-12-06T05:00:00Z"),
        status: "no_eligible_accept",
        rawResponseMeta: { sellerRequestId: "kristo-2026-12-06-signal" },
      },
      {
        endpointId: ep!.id,
        attemptedAt: new Date("2026-12-06T06:00:00Z"),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: "0xshouldnotappear",
        rawResponseMeta: { sellerRequestId: "kristo-2026-12-06-signal" },
      },
      {
        endpointId: ep!.id,
        attemptedAt: new Date("2026-12-06T07:00:00Z"),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        rawResponseMeta: { sellerRequestId: "some-other-request" },
      },
      {
        // blind purchase: hidden from public readers until blind_until
        endpointId: ep!.id,
        attemptedAt: new Date("2026-12-06T08:00:00Z"),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        blindUntil: new Date(Date.now() + 86_400_000),
        rawResponseMeta: { sellerRequestId: "kristo-2026-12-06-signal" },
      },
    ]);
    const rows = await readSellerRetestSection(db, "kristo-intelligence-api.onrender.com");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, "kristo-2026-12-06-signal");
    assert.deepEqual(
      rows[0]!.purchases.map((p) => [p.attemptedAt, p.status, p.delivered, p.endpointId === ep!.id]),
      [
        ["2026-12-06T06:00:00Z", "settled", true, true],
        ["2026-12-06T05:00:00Z", "no_eligible_accept", false, true],
      ],
    );
    assert.ok(!JSON.stringify(rows).includes("0xshouldnotappear"));
    assert.deepEqual(await readSellerRetestSection(db, "no-requests.example"), []);
  });
}
