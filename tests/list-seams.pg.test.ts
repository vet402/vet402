// list-seams pg（TEST_DATABASE_URL 必須。createdb -T vouch_test vouch_seams）
import { generateKeyPairSync } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("list-seams pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  process.env.AGENT_TRUST_PROFILE_ENABLED = "1";

  const PAY = "0x0000000000000000000000000000000000000abc";
  const payeeId = `eip155:8453:${PAY}`;
  const URL = "https://block-list-check.example/weather";
  const LISTING_OBS_ID = "00000000-0000-4000-8000-000000000099";
  const QUERY_PAY_TO = PAY;
  const PAY2 = "0x0000000000000000000000000000000000000def";
  const DOMAIN_ORIGIN = "block-list-check.example";

  function installTestSigningKey(): void {
    const { privateKey } = generateKeyPairSync("ed25519");
    process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    resetResponseSigningCacheForTests();
  }

  async function seedListing(withDelivery = true) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, x402_l1_purchases, x402_l0_probes RESTART IDENTITY CASCADE`);
    const rid = resourceId("GET", URL);
    await db.insert(schema.x402Endpoints).values({
      id: LISTING_OBS_ID,
      resourceKey: normalizeResourceKey(URL),
      resourceUrl: URL,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY,
      payeeId,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: URL,
      resourceId: rid,
    });
    if (withDelivery) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: LISTING_OBS_ID,
        probedAt: new Date("2026-01-01T00:00:00Z"),
        method: "GET",
        verdict: "pass",
      });
      await db.insert(schema.x402L1Purchases).values({
        endpointId: LISTING_OBS_ID,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${LISTING_OBS_ID.replace(/-/g, "").slice(0, 32)}${"b".repeat(32)}`,
        attemptedAt: new Date("2026-01-01T00:00:00Z"),
        network: "eip155:8453",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: PAY,
        amountUnits: "1000",
        spentUnits: "1000",
        latencyMs: 100,
        l2Schema: "no_declaration",
      });
    }
    invalidateDecisionCache();
  }

  describe("list-seams pg", { concurrency: false }, () => {
  test("global block: protect eligibility aborts like check", async () => {
    installTestSigningKey();
    await seedListing();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    await getDb()!.insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY, listType: "blacklist" });
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { runSafePayProtectEligibility } = await import("@/lib/protect/safe-pay-eligibility");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const out = await runSafePayProtectEligibility(mcpDeps(), { url: URL, amount_usd: 1 });
    const check = await checkSeller(mcpDeps(), { url: URL, method: "GET" });
    assert.equal(check.recommendation, "BLOCK");
    assert.ok(check.reason_codes.includes("operator_blacklist"));
    assert.equal(out.enabled, true);
    if (!out.enabled || !("eval" in out)) throw new Error("expected eval");
    assert.equal(out.eval.next_action.action_kind, "abort");
    assert.equal(out.eval.next_action.reason_code, "score_blocked");
  });

  test("global block: agent trust profile lists BLOCK and overall_verdict BLOCK", async () => {
    installTestSigningKey();
    await seedListing();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    await getDb()!.insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY, listType: "blacklist" });
    const { buildAgentTrustProfile } = await import("@/lib/protect/agent-trust-profile");
    const profile = await buildAgentTrustProfile({ payTo: QUERY_PAY_TO });
    assert.ok(!("error" in profile), JSON.stringify(profile));
    const p = profile as {
      listings: Array<{ url: string; verdict: string; reason_codes: string[] }>;
      aggregate: { overall_verdict: string };
    };
    const row = p.listings.find((l) => l.url === URL);
    assert.ok(row);
    assert.equal(row!.verdict, "BLOCK");
    assert.ok(row!.reason_codes.includes("operator_blacklist"));
    assert.equal(p.aggregate.overall_verdict, "BLOCK");
  });

  test("manual list unreadable: protect eligibility HTTP 503 and agent trust throws", async () => {
    installTestSigningKey();
    await seedListing();
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const orig = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async function () {
      throw new Error("manual_list_unavailable");
    };
    const { POST } = await import("@/app/api/v1/safe-pay/protect-eligibility/route");
    const { NextRequest } = await import("next/server");
    try {
      const res = await POST(
        new NextRequest("http://localhost/api/v1/safe-pay/protect-eligibility", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: URL, amount_usd: 1 }),
        }),
      );
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code: string; message: string };
      assert.equal(body.code, "E_UNAVAILABLE");
      assert.equal(body.message, "This check cannot be answered right now. Try again in a minute.");
      const { runSafePayProtectEligibility } = await import("@/lib/protect/safe-pay-eligibility");
      await assert.rejects(
        () => runSafePayProtectEligibility(mcpDeps(), { url: URL, amount_usd: 1 }),
        /manual_list_unavailable/,
      );
      const { buildAgentTrustProfile } = await import("@/lib/protect/agent-trust-profile");
      await assert.rejects(() => buildAgentTrustProfile({ payTo: QUERY_PAY_TO }), /manual_list_unavailable/);
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = orig;
    }
  });

  test("one global block leaves the other listing unchanged and sets overall BLOCK", async () => {
    installTestSigningKey();
    await seedListing();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    const url2 = "https://block-list-check.example/other";
    const id2 = "00000000-0000-4000-8000-000000000098";
    await db.insert(schema.x402Endpoints).values({
      id: id2,
      resourceKey: normalizeResourceKey(url2),
      resourceUrl: url2,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY2,
      payeeId: `eip155:8453:${PAY2}`,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: url2,
      resourceId: resourceId("GET", url2),
    });
    await db.insert(schema.x402L0Probes).values({
      endpointId: id2,
      probedAt: new Date("2026-01-01T00:00:00Z"),
      method: "GET",
      verdict: "pass",
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId: id2,
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${id2.replace(/-/g, "").slice(0, 32)}${"c".repeat(32)}`,
      attemptedAt: new Date("2026-01-01T00:00:00Z"),
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      payTo: PAY2,
      amountUnits: "1000",
      spentUnits: "1000",
      latencyMs: 100,
      l2Schema: "no_declaration",
    });
    invalidateDecisionCache();
    const { buildAgentTrustProfile } = await import("@/lib/protect/agent-trust-profile");
    const query = { origin: DOMAIN_ORIGIN };
    type Profile = {
      listings: Array<{ url: string; verdict: string; reason_codes: string[]; protect_adjusted_lower_bound: number }>;
      aggregate: { overall_verdict: string };
    };
    const pick = (p: Profile, url: string) => p.listings.find((l) => l.url === url)!;
    const before = (await buildAgentTrustProfile(query)) as Profile;
    assert.equal(before.listings.length, 2);
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: "0x" + "22".repeat(20),
      listType: "blacklist",
    });
    invalidateDecisionCache();
    const unrelated = (await buildAgentTrustProfile(query)) as Profile;
    assert.deepEqual(unrelated.listings, before.listings);
    assert.deepEqual(unrelated.aggregate, before.aggregate);
    await db.insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    const after = (await buildAgentTrustProfile(query)) as Profile;
    assert.deepEqual(pick(after, url2), pick(before, url2));
    assert.equal(pick(after, URL).verdict, "BLOCK");
    assert.ok(pick(after, URL).reason_codes.includes("operator_blacklist"));
    assert.equal(after.aggregate.overall_verdict, "BLOCK");
  });

  test("per-key block does not affect keyless agent trust; global block does", async () => {
    installTestSigningKey();
    await seedListing();
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { buildAgentTrustProfile } = await import("@/lib/protect/agent-trust-profile");
    const perKey = new ManualListLookupSession();
    perKey.seedPolicyForTest("key-only", PAY, { effective: "blacklist", visible: "blacklist", isGlobal: false });
    perKey.ensurePolicies = async () => {};
    const ignored = await buildAgentTrustProfile({ payTo: QUERY_PAY_TO }, { manualListSession: perKey });
    assert.ok(!("error" in ignored));
    const ignoredRow = (ignored as { listings: Array<{ verdict: string; reason_codes: string[] }> }).listings[0]!;
    assert.notEqual(ignoredRow.verdict, "BLOCK");
    assert.equal(ignoredRow.reason_codes.includes("operator_blacklist"), false);
    const global = new ManualListLookupSession();
    global.seedPolicyForTest(undefined, PAY, { effective: "blacklist", visible: "blacklist", isGlobal: true });
    global.ensurePolicies = async () => {};
    const hit = await buildAgentTrustProfile({ payTo: QUERY_PAY_TO }, { manualListSession: global });
    assert.ok(!("error" in hit));
    const hitRow = hit as {
      listings: Array<{ verdict: string; reason_codes: string[] }>;
      aggregate: { overall_verdict: string };
    };
    assert.equal(hitRow.listings[0]!.verdict, "BLOCK");
    assert.ok(hitRow.listings[0]!.reason_codes.includes("operator_blacklist"));
    assert.equal(hitRow.aggregate.overall_verdict, "BLOCK");
  });

  test("batched manual list lookup prefetches wallets before per-listing blacklist checks", async () => {
    installTestSigningKey();
    await seedListing();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { resourceId } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    const url2 = "https://block-list-check.example/other";
    const id2 = "00000000-0000-4000-8000-000000000098";
    await db.insert(schema.x402Endpoints).values({
      id: id2,
      resourceKey: normalizeResourceKey(url2),
      resourceUrl: url2,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY2,
      payeeId: `eip155:8453:${PAY2}`,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: url2,
      resourceId: resourceId("GET", url2),
    });
    await db.insert(schema.x402L0Probes).values({
      endpointId: id2,
      probedAt: new Date("2026-01-01T00:00:00Z"),
      method: "GET",
      verdict: "pass",
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId: id2,
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${id2.replace(/-/g, "").slice(0, 32)}${"c".repeat(32)}`,
      attemptedAt: new Date("2026-01-01T00:00:00Z"),
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      payTo: PAY2,
      amountUnits: "1000",
      spentUnits: "1000",
      latencyMs: 100,
      l2Schema: "no_declaration",
    });
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    invalidateDecisionCache();
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const origSelect = db.select.bind(db);
    const origExecute = db.execute.bind(db);
    let queries = 0;
    (db as { select: typeof db.select }).select = function (
      this: unknown,
      ...args: Parameters<typeof db.select>
    ) {
      queries += 1;
      return origSelect(...args);
    } as typeof db.select;
    (db as { execute: typeof db.execute }).execute = function (
      this: unknown,
      ...args: Parameters<typeof db.execute>
    ) {
      queries += 1;
      return origExecute(...args);
    } as typeof db.execute;
    const selectsDuringEnsure: number[] = [];
    const firstBatchWallets: number[] = [];
    const origEnsure = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async function (...args) {
      const before = queries;
      if (firstBatchWallets.length === 0) firstBatchWallets.push((args[1] as readonly string[]).length);
      try {
        return await origEnsure.apply(this, args);
      } finally {
        selectsDuringEnsure.push(queries - before);
      }
    };
    try {
      const { buildAgentTrustProfile } = await import("@/lib/protect/agent-trust-profile");
      const profile = await buildAgentTrustProfile({ origin: DOMAIN_ORIGIN });
      assert.ok(!("error" in profile));
      assert.equal((profile as { listings: unknown[] }).listings.length, 2);
      assert.deepEqual(firstBatchWallets, [2]);
      assert.equal(selectsDuringEnsure.reduce((a, b) => a + b, 0), 1);
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = origEnsure;
      (db as { select: typeof db.select }).select = origSelect;
      (db as { execute: typeof db.execute }).execute = origExecute;
    }
  });
  });
}