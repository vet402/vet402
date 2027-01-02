// POST /api/v1/sellers/setup with a real database.
// createdb -T tpl0102 setup_route_1
// TEST_DATABASE_URL=postgres://localhost/setup_route_1 npx tsx --test --test-concurrency=1 --test-force-exit tests/seller-setup-route.pg.test.ts
import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { canonicalUrl, endpointHash, resourceId } from "@/lib/ids/canonical";
import { handleSellerSetupPost } from "@/lib/seller-setup/handle-route";
import { readSellerSetupHistory } from "@/lib/seller-setup/history";
import { sellerSetupReaders } from "@/lib/seller-setup/readers";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const CHAIN = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAY = "0x00000000000000000000000000000000000000b2";
const URL_ = "https://setup-route.example/v1";
const T = Date.now() - 30 * 86_400_000;

describe("seller setup route", { skip: !TEST_DB }, () => {
  if (!TEST_DB) return;
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const endpointId = randomUUID();

  beforeEach(async () => {
    await getDb()!.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_l0_probes RESTART IDENTITY CASCADE`);
    await getDb()!.insert(schema.x402Endpoints).values({
      id: endpointId, resourceKey: resourceId("POST", URL_), resourceUrl: URL_, canonicalUrl: canonicalUrl(URL_)!.url, resourceId: resourceId("POST", URL_),
      endpointHash: endpointHash(URL_), method: "POST", network: CHAIN, payTo: PAY, source: "cdp_bazaar", status: "active",
    });
  });

  /** A purchase the way l1-runner.ts writes it. `at` has microseconds, as the database clock does. */
  async function buy(at: number, receipt: "present" | "absent" | "over_cap" | null, over: Partial<typeof schema.x402L1Purchases.$inferInsert> = {}) {
    const id = randomUUID();
    await getDb()!.insert(schema.x402L1Purchases).values({
      id, endpointId, status: "settled", network: CHAIN, asset: USDC, payTo: PAY, spentUnits: "1", amountUnits: "1", attemptedAt: new Date(at), httpStatusPaid: 200,
      payloadNonEmpty: true, txHash: `0x${id.replaceAll("-", "").padEnd(64, "0")}`, authNonce: id,
      rawSettlement: { success: true, ...(receipt === null ? {} : { offerReceiptCheck: { checkVersion: 1, receipt } }) }, ...over,
    });
    await getDb()!.execute(sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at + interval '456 microseconds' WHERE id = ${id}`);
  }
  const receipts = () => sellerSetupReaders().readReceipts(URL_, "POST");

  test("no purchase, one without a recorded answer, one too large and one not shown yet all say nothing", async () => {
    assert.equal(await receipts(), "unread");
    await buy(T, null);
    await buy(T + 1000, "over_cap");
    await buy(T + 2000, "present", { blindUntil: new Date(Date.now() + 86_400_000) });
    assert.equal(await receipts(), "unread");
  });

  test("the latest answer decides, and its time is before the first purchase that showed it", async () => {
    await buy(T, "absent");
    assert.deepEqual(await receipts(), { issued: false, changed_at_ms: T - 1 });
    await buy(T + 1000, "present");
    await buy(T + 2000, null);
    await buy(T + 3000, "present");
    assert.deepEqual(await receipts(), { issued: true, changed_at_ms: T + 999 });
    await buy(T + 4000, "absent", { blindUntil: new Date(Date.now() + 86_400_000) });
    assert.deepEqual(await receipts(), { issued: true, changed_at_ms: T + 999 });
    await buy(T + 5000, "absent");
    assert.deepEqual(await receipts(), { issued: false, changed_at_ms: T + 4999 });
  });

  test("a shop whose one purchase came with a receipt is done, from the 402 to the answer", async () => {
    const offer = { scheme: "exact", network: CHAIN, asset: USDC, payTo: PAY, amount: "1", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
    const need = { x402Version: 2, resource: { url: URL_, description: "x", mimeType: "application/json" }, accepts: [offer] };
    const header = Buffer.from(JSON.stringify(need)).toString("base64");
    const gate = async () => ({ allowed: true, limit: 1, remaining: 1, resetAt: 0 });
    const ask = () => handleSellerSetupPost({ url: URL_, method: "POST" }, "203.0.113.50", {
      ipLimit: gate, hostLimit: gate,
      readerCtx: {
        resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
        fetchImpl: async () => new Response("{}", { status: 402, headers: { "content-type": "application/json", "payment-required": header } }),
        dbPresent: false, catalogLookup: async () => "absent" as const,
      },
    });
    await getDb()!.insert(schema.x402L0Probes).values({ endpointId, probedAt: new Date(T - 5000), verdict: "pass", httpStatus: 402, method: "POST", rawResponseMeta: { offered: [offer] } });
    const before = await ask();
    assert.ok(before.ok);
    assert.deepEqual(before.body.next, { part: "test_buy", action: "do" }, "without a purchase the receipt is unread, and the purchase is what the shop can ask for");
    await buy(T, "present");
    const after = await ask();
    assert.ok(after.ok);
    assert.deepEqual(after.body.steps.map((s) => s.reason), ["ok", "not_open", "ok", "not_open", "ok"]);
    assert.deepEqual(after.body.next, { done: true });
  });

  test("nothing of a recorded 402 is in the answer", async () => {
    const offer = { scheme: "exact", network: CHAIN, asset: USDC, payTo: PAY, amount: "1", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
    const secret = "recorded-402-marker";
    await buy(T, "present", {
      challenge402: { accepts: [{ ...offer, extra: { ...offer.extra, note: secret }, description: secret }], resource: { url: URL_, description: secret } },
      paymentPayload: { payload: { signature: secret } },
    });
    const offers = [{ network: CHAIN, asset: USDC, pay_to: PAY, amount: "1" }];
    const history = await readSellerSetupHistory(URL_, "POST", offers);
    assert.ok(history !== "unread");
    assert.equal(history.terms_changed_at_ms, T - 1, "the recorded 402 was read");
    assert.deepEqual(Object.keys(history).sort(), ["terms_changed_at_ms", "test_buy"]);
    assert.ok(!JSON.stringify(history).includes(secret));
  });

  test("the route is closed without the flag, and answers each method with it", async () => {
    const mod = await import("@/app/api/v1/sellers/setup/route");
    const post = (body: string) => mod.POST(new NextRequest("http://localhost/api/v1/sellers/setup", { method: "POST", body }));
    const keep = process.env.SELLER_SETUP_ENABLED;
    try {
      for (const v of ["", "false", "1"]) {
        process.env.SELLER_SETUP_ENABLED = v;
        assert.equal((await post(JSON.stringify({ url: URL_ }))).status, 404);
        assert.equal(mod.GET().status, 404);
      }
      process.env.SELLER_SETUP_ENABLED = "true";
      assert.equal(mod.GET().status, 405);
      for (const body of ["", "{", JSON.stringify({ url: URL_, pad: "x".repeat(70_000) }), "{}"]) {
        const res = await post(body);
        assert.equal(res.status, 400);
        assert.equal(res.headers.get("cache-control"), "no-store");
        const said = (await res.json()) as Record<string, unknown>;
        assert.deepEqual(Object.keys(said).sort(), ["documentation", "error", "message"]);
      }
    } finally {
      if (keep === undefined) delete process.env.SELLER_SETUP_ENABLED;
      else process.env.SELLER_SETUP_ENABLED = keep;
    }
  });
});
