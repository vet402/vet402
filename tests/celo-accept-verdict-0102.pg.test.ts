// Celo accept verdict integration (2027-01-05.1).
// createdb -T tpl0102 cur_celoaccept_$RANDOM
// TEST_DATABASE_URL=postgres://localhost/cur_celoaccept_... timeout 300 npx tsx --test --test-force-exit --test-concurrency=2 tests/celo-accept-verdict-0102.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const CELO = "eip155:42220";
const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const AFTER_RULES = new Date("2027-01-06T12:00:00.000Z");

if (!TEST_DB) {
  test("celo-accept-verdict pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("celo accept verdict scenarios", { concurrency: 1 }, async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId, endpointHash, canonicalUrl } = await import("@/lib/ids/canonical");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { CHAIN_PROFILES } = await import("../packages/sdk/src/chain-profile.js");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { CATALOG_SOURCE } = await import("@/lib/observatory/catalog-source");
    const BASE = CHAIN_PROFILES.base.network;

    const db = getDb()!;
    const PAY = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const PAY_OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const celoAcc = (payTo: string) => [
      {
        scheme: "exact",
        network: CELO,
        amount: "1000",
        asset: CELO_USDC,
        payTo: payTo,
        extra: { name: "USDC", version: "2" },
      },
    ];
    const deps = (over: Record<string, unknown> = {}) => ({ ...mcpDeps(), now: () => AFTER_RULES, captureUsageNetwork: () => {}, ...over });

    const url = "https://celo-accept-0102.example/api";
    const canon = canonicalUrl(url)!;
    const rid = resourceId("GET", canon.url);
    const parsed = new URL(canon.url);
    const hostKey = `${parsed.host}${parsed.pathname}`.toLowerCase();

    async function reset() {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_l0_probes CASCADE`);
      invalidateDecisionCache();
    }

    async function insertBase(raw: unknown, over: { payTo?: string; lastSeenAt?: Date; source?: string } = {}) {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: hostKey.toLowerCase(),
          resourceUrl: url,
          canonicalUrl: canon.url,
          resourceId: rid,
          source: over.source ?? "celo_accept_test",
          network: BASE,
          method: "GET",
          payTo: over.payTo ?? PAY,
          status: "active",
          endpointHash: endpointHash(canon.url),
          rawAccepts: raw,
          firstSeenAt: new Date("2026-01-01"),
          lastSeenAt: over.lastSeenAt ?? new Date("2027-01-05T12:00:00.000Z"),
        })
        .returning();
      return ep.id as string;
    }

    async function settled(endpointId: string, net = CELO, payTo = PAY) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: new Date("2027-01-05T10:00:00.000Z"),
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${"a".repeat(64)}`,
        network: net,
        payTo,
        asset: CELO_USDC.toLowerCase(),
        amountUnits: "1000",
      });
    }

    await t.test("cond 12: no gate accept stays network_unmatched", async () => {
      await reset();
      await insertBase([]);
      const out = await checkSeller(deps(), { url, method: "GET", network: CELO });
      assert.equal(out.network_unmatched, true);
      assert.equal(out.recommendation, null);
    });

    await t.test("cond 2: only Base delivered does not ALLOW on Celo ask", async () => {
      await reset();
      const id = await insertBase(celoAcc(PAY));
      await settled(id, BASE, PAY);
      const out = await checkSeller(deps(), { url, method: "GET", network: CELO });
      assert.equal(out.network_unmatched, undefined);
      assert.notEqual(out.recommendation, "ALLOW");
      assert.equal(out.delivery?.delivered_on_asked_network, 0);
    });

    await t.test("Celo delivery yields verdict without network_unmatched", async () => {
      await reset();
      const id = await insertBase(celoAcc(PAY));
      await settled(id, CELO, PAY);
      const out = await checkSeller(deps(), { url, method: "GET", network: CELO });
      assert.equal(out.network_unmatched, undefined);
      assert.ok(out.recommendation === "ALLOW" || out.recommendation === "WARN" || out.recommendation === "BLOCK");
      assert.equal(out.delivery?.delivered, 1);
    });

    await t.test("cond 10: stale cdp_bazaar catalog stays network_unmatched", async () => {
      await reset();
      await insertBase(celoAcc(PAY), { source: CATALOG_SOURCE, lastSeenAt: new Date("2020-01-01T00:00:00.000Z") });
      const out = await checkSeller(deps(), { url, method: "GET", network: CELO });
      assert.equal(out.network_unmatched, true);
    });

    await t.test("cond 8: delisted Celo column row blocks raw_accepts path", async () => {
      await reset();
      const baseId = await insertBase(celoAcc(PAY));
      await db.insert(schema.x402Endpoints).values({
        resourceKey: hostKey.toLowerCase() + ":celo",
        resourceUrl: url,
        canonicalUrl: canon.url,
        resourceId: rid,
        source: "celo_accept_delisted",
        network: CELO,
        method: "GET",
        payTo: PAY_OTHER,
        status: "delisted",
        endpointHash: endpointHash(canon.url + "#celo"),
        firstSeenAt: new Date("2026-01-01"),
        lastSeenAt: new Date(),
      });
      await settled(baseId, CELO, PAY);
      const out = await checkSeller(deps(), { url, method: "GET", network: CELO });
      assert.equal(out.network_unmatched, true);
    });

    await t.test("Base named query unchanged JSON aside from rules_version string", async () => {
      await reset();
      const id = await insertBase(celoAcc(PAY));
      await settled(id, BASE, PAY);
      const stripRv = (o: Record<string, unknown>) => {
        const c = { ...o };
        delete c.rules_version;
        delete c.as_of;
        delete c.receipt;
        return c;
      };
      const before = stripRv((await checkSeller(deps(), { url, method: "GET", network: BASE })) as Record<string, unknown>);
      await checkSeller(deps(), { url, method: "GET", network: CELO });
      const after = stripRv((await checkSeller(deps(), { url, method: "GET", network: BASE })) as Record<string, unknown>);
      assert.deepEqual(after, before);
    });
  });
}