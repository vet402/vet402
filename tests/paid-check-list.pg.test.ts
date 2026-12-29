// paid/check × ブロック名簿（設計書の表）。TEST_DATABASE_URL 必須。
// createdb -T vouch_test vouch_paidlist
// Run: TEST_DATABASE_URL=postgres:///vouch_paidlist npx tsx --test --test-force-exit --test-concurrency=1 tests/paid-check-list.pg.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("paid-check-list pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";
  delete process.env.KEYLESS_DAILY_X402;

  const PAY = "0x0000000000000000000000000000000000000abc";
  const payeeId = `eip155:8453:${PAY}`;
  const SELLER_URL = "https://paid-check-list.example/weather";
  const LISTING_OBS_ID = "00000000-0000-4000-8000-000000000099";
  const KEY_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const OWNER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const OTHER_KEY = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const OTHER_OWNER = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const BASE_PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
  const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    // Payments go to the memory store here. The payments table refuses TRUNCATE, so only this file's own rows go.
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    for (const owner of [OWNER, OTHER_OWNER]) {
      await db.execute(sql`DELETE FROM api_keys WHERE user_id = ${owner}::uuid`);
      await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    }
  });

  async function seedListing(db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const rid = resourceId("GET", SELLER_URL);
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await db.insert(schema.x402Endpoints).values({
      id: LISTING_OBS_ID,
      resourceKey: `GET ${SELLER_URL}`,
      resourceUrl: SELLER_URL,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY,
      payeeId,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: SELLER_URL,
      resourceId: rid,
    });
    return rid;
  }

  async function seedKey(
    db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>,
    keyId: string,
    owner: string,
    email: string,
  ) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid OR email = ${email}`);
    await db.insert(schema.accounts).values({ id: owner, email, plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: `${keyId}-hash`,
      plan: "free",
      ownerRelation: "external",
    });
  }

  const passthroughCache = ((fn: () => Promise<unknown>) => async () => fn()) as NonNullable<
    Parameters<typeof import("@/lib/api/check-seller-cache").__setCheckSellerCacheForTests>[0]
  >;

  async function paidCheck(opts: { sig: string; bearer?: string; settles?: { n: number } }) {
    const { NextRequest } = await import("next/server");
    const { handlePaidCheck } = await import("@/lib/paid-check/handler");
    const { createMemoryPaymentStore } = await import("@/lib/payments/core/store-memory");
    const { b64json } = await import("@/lib/x402/base-usdc");
    const { signBasePayment } = await import("./helpers/receive-payment-signers");
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
    process.env.PROXY_HEADER_SOURCE = "generic";
    let settles = 0;
    const prev = globalThis.fetch;
    globalThis.fetch = async (url: string | URL | Request) => {
      const path = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString()).pathname;
      if (path.endsWith("/verify")) {
        return new Response(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), { status: 200 });
      }
      settles++;
      return new Response(
        JSON.stringify({ success: true, transaction: `0x${"dd".repeat(32)}`, network: "eip155:8453", payer: "0x1111111111111111111111111111111111111111" }),
        { status: 200 },
      );
    };
    const nonce = (`0x${opts.sig.padEnd(64, opts.sig).slice(0, 64)}`) as `0x${string}`;
    const sig = opts.sig.startsWith("ey") ? opts.sig : b64json(await signBasePayment({ amount: "2000", payTo: BASE_PAYTO, nonce }));
    const headers: Record<string, string> = { "PAYMENT-SIGNATURE": sig };
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    try {
      const res = await handlePaidCheck(
        new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER_URL)}`, { headers }),
        { paymentStore: createMemoryPaymentStore(), recordOverage: async () => {} },
      );
      if (opts.settles) opts.settles.n = settles;
      return res;
    } finally {
      globalThis.fetch = prev;
    }
  }

  test("row: valid key, list hit, valid signature → BLOCK operator_blacklist, one settle", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "owner@example.com");
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const settles = { n: 0 };
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
        async () => ({ kind: "valid", ctx: { apiKeyId: KEY_ID, plan: "free" } }),
        async () => {
          const res = await paidCheck({ sig: "01", bearer: "vk_live_x", settles });
          const body = await res.json();
          assert.equal(res.status, 200);
          assert.equal(body.recommendation, "BLOCK");
          assert.ok(body.reason_codes?.includes("operator_blacklist"));
          assert.equal(settles.n, 1);
        },
      );
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: other caller key does not see my block list", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "mine@example.com");
    await seedKey(db, OTHER_KEY, OTHER_OWNER, "other@example.com");
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
        async () => ({ kind: "valid", ctx: { apiKeyId: OTHER_KEY, plan: "free" } }),
        async () => {
          const res = await paidCheck({ sig: "02", bearer: "vk_other", settles });
          const body = await res.json();
          assert.equal(res.status, 200);
          assert.notEqual(body.recommendation, "BLOCK");
          assert.equal(settles.n, 1);
        },
      );
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: valid key, list unreadable, first payment → 503 charged false", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "unread@example.com");
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const orig = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async function () {
      throw new Error("manual_list_unavailable");
    };
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
        async () => ({ kind: "valid", ctx: { apiKeyId: KEY_ID, plan: "free" } }),
        async () => {
          const res = await paidCheck({ sig: "03", bearer: "vk_x", settles });
          const body = await res.json();
          assert.equal(res.status, 503);
          assert.equal(body.error, "temporarily_unavailable");
          assert.equal(body.charged, false);
          assert.equal(settles.n, 0);
        },
      );
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = orig;
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: valid key, list miss, one settle, not operator_blacklist", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "miss@example.com");
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
        async () => ({ kind: "valid", ctx: { apiKeyId: KEY_ID, plan: "free" } }),
        async () => {
          const res = await paidCheck({ sig: "11", bearer: "vk_miss", settles });
          const body = await res.json();
          assert.equal(res.status, 200);
          assert.equal(body.reason_codes?.includes("operator_blacklist"), false);
          assert.equal(settles.n, 1);
        },
      );
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: no key uses the answer of a caller without a personal hit", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "glob@example.com");
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(async () => ({ kind: "none" }), async () => {
        const res = await paidCheck({ sig: "12", settles });
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.equal(body.reason_codes?.includes("operator_blacklist"), false);
        assert.equal(settles.n, 1);
        assert.equal(JSON.stringify(body).includes(KEY_ID), false);
      });
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: rejected key is a 401 before the payment and does not settle", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "rej@example.com");
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
        async () => ({
          kind: "rejected",
          error: new Response(JSON.stringify({ error: "invalid_api_key" }), { status: 401 }),
        }),
        async () => {
          const res = await paidCheck({ sig: "13", bearer: "vk_bad", settles });
          const body = await res.json();
          // 2026-12-28 まとめ 2: 無効な鍵は、払う前に断る（前は鍵なしの答えで決済していた）。
          assert.equal(res.status, 401);
          assert.deepEqual([body.error, body.charged], ["invalid_api_key", false]);
          assert.equal(body.reason_codes, undefined);
          assert.equal(settles.n, 0);
        },
      );
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("row: key table unreadable on first payment is 503 and does not settle", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const db = getDb()!;
    await seedListing(db);
    await seedKey(db, KEY_ID, OWNER, "keydown@example.com");
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { runWithResolveApiKeyAttemptOverrideForPaidCheckTest } = await import("@/lib/paid-check/handler");
    const settles = { n: 0 };
    try {
      await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(async () => {
        throw new Error("manual_list_unavailable");
      }, async () => {
        const res = await paidCheck({ sig: "14", bearer: "vk_down", settles });
        const body = await res.json();
        assert.equal(res.status, 503);
        assert.equal(body.error, "temporarily_unavailable");
        assert.equal(body.charged, false);
        assert.equal(body.already_paid, undefined);
        assert.equal(settles.n, 0);
      });
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });
}