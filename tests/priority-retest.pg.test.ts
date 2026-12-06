// SAFE_PAY C3 on a real Postgres (2026-12-07). TEST_DATABASE_URL=postgres://localhost/<local test db> (schema by db:push).
//   1. A good payment stores one priority_retest_requests row and one x402_overage_payments row (route paid:priority-retest).
//   2. The same transaction cannot buy a second request, also when 10 claims race.
//   3. The hourly cron moves a pending request to L0 and then to L1 (status pending → l0_done → done).
// The facilitator, the catalog lookup, the probe and the L1 batch are fakes. The payer is a test key. No network, no money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("priority retest pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  const LISTING = "https://seller-pg.example/v1/q";
  const LISTING_PAY_TO = "0x2222222222222222222222222222222222222222";
  const RECEIVER = process.env.PAID_CHECK_BASE_PAYTO;
  const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE priority_retest_requests`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = 'paid:priority-retest'`);
    await db.execute(sql`DELETE FROM ip_rate_limits`);
    return { db, sql };
  }

  async function signedPayment(nonce: string): Promise<string> {
    const { USDC, paymentRequirements } = await import("@/lib/x402/base-usdc");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const auth = { from: payer.address, to: RECEIVER as `0x${string}`, value: "5000000", validAfter: (now - 60n).toString(), validBefore: (now + 120n).toString(), nonce };
    const signature = await payer.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
      types: { TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ] },
      primaryType: "TransferWithAuthorization",
      message: { from: auth.from, to: auth.to, value: 5_000_000n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: nonce as `0x${string}` },
    });
    return Buffer.from(JSON.stringify({ x402Version: 2, accepted: paymentRequirements({ amount: "5000000", payTo: RECEIVER }), payload: { signature, authorization: auth } })).toString("base64");
  }

  let ip = 0;
  function post(payment: string): NextRequest {
    ip++;
    return new NextRequest("https://vet402.com/api/v1/sellers/priority-retest", {
      method: "POST", body: JSON.stringify({ url: LISTING }),
      headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${ip}`, "PAYMENT-SIGNATURE": payment },
    });
  }

  function deps(tx: string) {
    return {
      findListing: async (url: string) => (url === LISTING ? { id: "00000000-0000-4000-8000-0000000000e1", network: "eip155:8453", payTo: LISTING_PAY_TO } : null),
      verifyPayment: async () => ({ isValid: true }),
      settlePayment: async () => ({ kind: "settled" as const, result: { success: true, transaction: tx, network: "eip155:8453", payer: payer.address } }),
      isOwnPayer: async () => false,
    };
  }

  const rows = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];

  test("a good payment stores one request and one payment row, and the same tx cannot buy a second one", async () => {
    const { db, sql } = await setup();
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const tx = `0x${"c1".repeat(32)}`;
    const ok = await handlePriorityRetest(post(await signedPayment(`0x${"41".repeat(32)}`)), deps(tx));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    const reqs = rows(await db.execute(sql`SELECT id, url, method, host, network, pay_to, payment_ref, status, l1_due_at - l0_due_at AS gap FROM priority_retest_requests`));
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].id, body.id);
    assert.equal(reqs[0].payment_ref, tx);
    assert.equal(reqs[0].status, "pending");
    assert.equal(reqs[0].pay_to, LISTING_PAY_TO);
    const pays = rows(await db.execute(sql`SELECT network, rail, payer, amount_atomic, route, is_own_wallet FROM x402_overage_payments WHERE tx = ${tx}`));
    assert.equal(pays.length, 1);
    assert.deepEqual({ ...pays[0] }, { network: "eip155:8453", rail: "x402", payer: payer.address, amount_atomic: "5000000", route: "paid:priority-retest", is_own_wallet: false });

    // The first request ran, so the second attempt reaches the payment, and the tx is refused.
    await db.execute(sql`UPDATE priority_retest_requests SET status = 'done'`);
    const again = await handlePriorityRetest(post(await signedPayment(`0x${"41".repeat(32)}`)), deps(tx));
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error, "payment_already_used");
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM priority_retest_requests`)).length, 1);
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM x402_overage_payments WHERE tx = ${tx}`)).length, 1);
  });

  test("10 racing claims of one tx: exactly one request row", async () => {
    const { db, sql } = await setup();
    const { insertPaidPriorityRetest, newPriorityRetestRequest } = await import("@/lib/observatory/priority-retest");
    const tx = `0x${"c2".repeat(32)}`;
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => {
      const r = newPriorityRetestRequest({ url: LISTING, payTo: LISTING_PAY_TO }, new Date(), `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`);
      if (!r.ok) throw new Error(r.error);
      return insertPaidPriorityRetest(db, r.row, { network: "eip155:8453", payer: payer.address, amountAtomic: "5000000", tx, isOwnWallet: false });
    }));
    assert.equal(results.filter((r) => r === "inserted").length, 1);
    assert.equal(rows(await db.execute(sql`SELECT 1 FROM priority_retest_requests WHERE payment_ref = ${tx}`)).length, 1);
  });

  test("the cron moves a pending request to L0 within the hour, then to L1", async () => {
    const { db, sql } = await setup();
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const { runPriorityRetest } = await import("@/lib/observatory/priority-retest");
    const ok = await handlePriorityRetest(post(await signedPayment(`0x${"42".repeat(32)}`)), deps(`0x${"c3".repeat(32)}`));
    assert.equal(ok.status, 200);
    const probes: string[] = [];
    const batches: { onlyEndpointId?: string }[] = [];
    const cronDeps = {
      db,
      probe: async (t: { resourceUrl: string }) => { probes.push(t.resourceUrl); return {} as never; },
      resolveEndpointId: async () => "00000000-0000-4000-8000-0000000000e1",
      runBatch: async (o: { onlyEndpointId?: string }) => { batches.push(o); return {} as never; },
    };
    const first = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l1Ran: 0, refused: 0, late: [] });
    let r = rows(await db.execute(sql`SELECT status, l0_done_at <= l0_due_at AS on_time, l1_done_at FROM priority_retest_requests`))[0];
    assert.equal(r.status, "l0_done");
    assert.equal(r.on_time, true);
    assert.equal(r.l1_done_at, null);
    const second = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l1Ran: 1, refused: 0, late: [] });
    r = rows(await db.execute(sql`SELECT status, l1_done_at <= l1_due_at AS on_time FROM priority_retest_requests`))[0];
    assert.equal(r.status, "done");
    assert.equal(r.on_time, true);
    assert.deepEqual(probes, [LISTING]);
    assert.equal(batches[0]?.onlyEndpointId, "00000000-0000-4000-8000-0000000000e1");
    const third = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(third, { skipped: null, open: 0, l0Ran: 0, l1Ran: 0, refused: 0, late: [] });
  });
}
