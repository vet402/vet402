// SAFE_PAY C3 on a real Postgres (2026-12-07). TEST_DATABASE_URL=postgres://localhost/<local test db> (schema by db:push).
//   1. A good payment stores one priority_retest_requests row and one x402_overage_payments row (route paid:priority-retest).
//   2. The same transaction cannot buy a second request, also when 10 claims race.
//   3. The hourly cron moves a pending request to L0 and then to L1 (status pending → l0_done → done).
//   4. done only when a paid attempt row (PAID_ATTEMPT_STATUSES) made for that request (raw_response_meta.priorityRetestId,
//      not blind) lands after the request (2026-12-09, narrowed by the second audit): the daily batch does not count.
//      budget denied, kill switch, seller cap and a listing that left the catalog do not count. Past l1_due_at with no
//      paid attempt closes as expired, a delisted listing closes as refused, and both write one refund-needed log line.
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
      // The purchase gate before settle is tested on real rows in tests/priority-retest-intake-gate.pg.test.ts. Here the cron is the subject.
      purchaseGate: async () => ({ ok: true as const }),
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

  const EP = "00000000-0000-4000-8000-0000000000e1";

  async function seedListing(db: { execute: (q: never) => Promise<unknown> }, sql: typeof import("drizzle-orm").sql) {
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints RESTART IDENTITY CASCADE` as never);
    await db.execute(sql`
      INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
      VALUES (${EP}::uuid, 'seller-pg.example/v1/q', ${LISTING}, ${LISTING}, 'GET', 'active')` as never);
  }

  /** A fake runL1Batch: writes the row the real runner writes for that outcome (or none), with the endpoint id it was given. */
  function fakeBatch(db: { execute: (q: never) => Promise<unknown> }, sql: typeof import("drizzle-orm").sql, status: string | null, calls: { onlyEndpointId?: string }[]) {
    return async (o: { onlyEndpointId?: string; priorityRetestRequestId?: string }) => {
      calls.push(o);
      if (status) {
        // The real runner tags the row of a priority run with the request id (raw_response_meta.priorityRetestId).
        await db.execute(sql`
          INSERT INTO x402_l1_purchases (endpoint_id, status, network, spent_units, attempted_at, raw_response_meta)
          VALUES (${o.onlyEndpointId!}::uuid, ${status}, 'eip155:8453', ${status === "settle_claimed" ? "10000" : "0"}, now(),
                  ${JSON.stringify(o.priorityRetestRequestId ? { priorityRetestId: o.priorityRetestRequestId } : {})}::jsonb)` as never);
      }
      return {} as never;
    };
  }

  async function paidRequest(nonce: string, txByte: string) {
    const { handlePriorityRetest } = await import("@/lib/observatory/priority-retest-intake");
    const ok = await handlePriorityRetest(post(await signedPayment(`0x${nonce.repeat(32)}`)), deps(`0x${txByte.repeat(32)}`));
    assert.equal(ok.status, 200);
    return (await ok.json()).id as string;
  }

  async function captureLogs<T>(fn: () => Promise<T>): Promise<{ out: T; lines: string[] }> {
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try {
      return { out: await fn(), lines };
    } finally {
      console.error = orig;
    }
  }

  test("the cron moves a pending request to L0 within the hour, then to L1 once a paid attempt is recorded", async () => {
    const { db, sql } = await setup();
    await seedListing(db as never, sql);
    const { runPriorityRetest } = await import("@/lib/observatory/priority-retest");
    await paidRequest("42", "c3");
    const probes: string[] = [];
    const batches: { onlyEndpointId?: string }[] = [];
    const cronDeps = {
      db,
      probe: async (t: { resourceUrl: string }) => {
        probes.push(t.resourceUrl);
        return { method: "GET", verdict: "pass", dialect: null, httpStatus: 402, has402Challenge: true, acceptsValid: true, priceConsistent: null, metadataConsistent: null, latencyMs: 5, failReason: null, rawResponseMeta: null } as never;
      },
      resolveEndpointId: async () => EP,
      runBatch: fakeBatch(db as never, sql, "settle_claimed", batches),
    };
    const first = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
    let r = rows(await db.execute(sql`SELECT status, l0_done_at <= l0_due_at AS on_time, l1_done_at FROM priority_retest_requests`))[0];
    assert.equal(r.status, "l0_done");
    assert.equal(r.on_time, true);
    assert.equal(r.l1_done_at, null);
    const second = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
    r = rows(await db.execute(sql`
      SELECT q.status, q.l1_done_at <= q.l1_due_at AS on_time, q.l1_purchase_id = p.id AS linked
      FROM priority_retest_requests q LEFT JOIN x402_l1_purchases p ON p.id = q.l1_purchase_id`))[0];
    assert.equal(r.status, "done");
    assert.equal(r.on_time, true);
    assert.equal(r.linked, true);
    assert.deepEqual(probes, [LISTING]);
    assert.equal(batches[0]?.onlyEndpointId, EP);
    // 2026-12-09 audit: the L0 of the request is stored in x402_l0_probes like any other L0 check.
    const l0 = rows(await db.execute(sql`SELECT verdict, raw_response_meta->>'priorityRetestId' AS req FROM x402_l0_probes WHERE endpoint_id = ${EP}::uuid`));
    assert.equal(l0.length, 1);
    assert.equal(l0[0].verdict, "pass");
    const third = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(third, { skipped: null, open: 0, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });

    // 2026-12-09 audit: GET ?id= on the route (paused or not) reads the status and the evidence purchase.
    const { GET } = await import("@/app/api/v1/sellers/priority-retest/route");
    const { PRIORITY_RETEST_PAUSED } = await import("@/lib/observatory/priority-retest-price");
    assert.equal(PRIORITY_RETEST_PAUSED, true, "the status read works while the paid route is paused");
    const reqRow = rows(await db.execute(sql`SELECT id, l1_purchase_id, l1_done_at FROM priority_retest_requests`))[0];
    const got = await GET(new NextRequest(`https://vet402.com/api/v1/sellers/priority-retest?id=${String(reqRow.id)}`, { headers: { "x-forwarded-for": `192.0.2.${++ip}` } }));
    assert.equal(got.status, 200);
    const status = await got.json();
    assert.equal(status.status, "done");
    assert.equal(status.evidence_purchase_id, String(reqRow.l1_purchase_id));
    assert.equal(status.closed_at, new Date(reqRow.l1_done_at as string).toISOString());
    assert.equal(status.refund_by, null);
    assert.equal(status.payment, "settled");
    assert.ok(!JSON.stringify(status).includes("0xc3c3"), "no transaction");
    const missing = await GET(new NextRequest("https://vet402.com/api/v1/sellers/priority-retest?id=00000000-0000-4000-8000-00000000ffff", { headers: { "x-forwarded-for": `192.0.2.${++ip}` } }));
    assert.equal(missing.status, 404);
  });

  // The runner writes budget_denied / halted rows (spent 0, never signed) and no row at all for the seller cap.
  for (const c of [
    { name: "daily budget denied", status: "budget_denied", nonce: "51", tx: "d1" },
    { name: "kill switch (halted)", status: "halted", nonce: "52", tx: "d2" },
    { name: "seller daily cap (no row)", status: null, nonce: "53", tx: "d3" },
  ]) {
    test(`${c.name}: no paid attempt, the request stays l0_done and is retried, then closes as expired after l1_due_at`, async () => {
      const { db, sql } = await setup();
      await seedListing(db as never, sql);
      const { runPriorityRetest, PRIORITY_RETEST_REFUND_LOG_TAG } = await import("@/lib/observatory/priority-retest");
      const id = await paidRequest(c.nonce, c.tx);
      await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done'`);
      const batches: { onlyEndpointId?: string }[] = [];
      const cronDeps = { db, probe: async () => ({}) as never, resolveEndpointId: async () => EP, runBatch: fakeBatch(db as never, sql, c.status, batches) };
      for (let hour = 0; hour < 2; hour++) {
        const out = await runPriorityRetest(cronDeps as never);
        assert.deepEqual(out, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
        const r = rows(await db.execute(sql`SELECT status, l1_done_at, l1_purchase_id FROM priority_retest_requests`))[0];
        assert.deepEqual({ ...r }, { status: "l0_done", l1_done_at: null, l1_purchase_id: null });
      }
      assert.equal(batches.length, 2, "retried on the next hourly run");
      // 24 hours later and still nothing bought: expired, refund needed, one log line, no more buying.
      const late = new Date(Date.now() + 24 * 3_600_000 + 60_000);
      const { out, lines } = await captureLogs(() => runPriorityRetest({ ...cronDeps, now: () => late } as never));
      assert.deepEqual(out, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 1, refundNeeded: [id], late: [id] });
      assert.equal(batches.length, 2, "no purchase after the due time");
      assert.equal(rows(await db.execute(sql`SELECT status FROM priority_retest_requests`))[0].status, "expired");
      const alerts = lines.filter((l) => l.includes(PRIORITY_RETEST_REFUND_LOG_TAG));
      assert.equal(alerts.length, 1);
      assert.match(alerts[0], new RegExp(`${id} closed as expired .*payment_ref 0x${c.tx.repeat(32)}`));
      // A closed request is not picked up again (no second alert).
      const again = await captureLogs(() => runPriorityRetest({ ...cronDeps, now: () => late } as never));
      assert.equal(again.out.skipped === null && again.out.open, 0);
      assert.equal(again.lines.filter((l) => l.includes(PRIORITY_RETEST_REFUND_LOG_TAG)).length, 0);
    });
  }

  test("delisted after payment: refused at L0 and at L1, refund needed, one log line each, nothing bought", async () => {
    const { db, sql } = await setup();
    await seedListing(db as never, sql);
    const { runPriorityRetest, PRIORITY_RETEST_REFUND_LOG_TAG } = await import("@/lib/observatory/priority-retest");
    const atL0 = await paidRequest("61", "e1");
    const batches: { onlyEndpointId?: string }[] = [];
    const cronDeps = { db, probe: async () => ({}) as never, resolveEndpointId: async () => null, runBatch: fakeBatch(db as never, sql, "settle_claimed", batches) };
    const first = await captureLogs(() => runPriorityRetest(cronDeps as never));
    assert.deepEqual(first.out, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 1, expired: 0, refundNeeded: [atL0], late: [] });
    assert.equal(first.lines.filter((l) => l.includes(PRIORITY_RETEST_REFUND_LOG_TAG) && l.includes(`${atL0} closed as refused (not_in_catalog)`)).length, 1);

    // Delisted between L0 and L1.
    await db.execute(sql`TRUNCATE priority_retest_requests`);
    const atL1 = await paidRequest("62", "e2");
    await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done'`);
    const second = await captureLogs(() => runPriorityRetest(cronDeps as never));
    assert.deepEqual(second.out, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 1, expired: 0, refundNeeded: [atL1], late: [] });
    assert.equal(second.lines.filter((l) => l.includes(PRIORITY_RETEST_REFUND_LOG_TAG) && l.includes(`${atL1} closed as refused`)).length, 1);
    assert.equal(rows(await db.execute(sql`SELECT status FROM priority_retest_requests`))[0].status, "refused");
    assert.equal(batches.length, 0);
  });

  test("done only from the purchase made for this request: before the request, the daily batch, a blind row and another request's row do not count", async () => {
    const { db, sql } = await setup();
    await seedListing(db as never, sql);
    const { runPriorityRetest } = await import("@/lib/observatory/priority-retest");
    await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at) VALUES (${EP}::uuid, 'settled', now() - interval '2 hours')`);
    const reqId = await paidRequest("71", "f1");
    await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done'`);
    const batches: { onlyEndpointId?: string }[] = [];
    const cronDeps = { db, probe: async () => ({}) as never, resolveEndpointId: async () => EP, runBatch: fakeBatch(db as never, sql, "request_error", batches) };
    const statusOf = async () => String(rows(await db.execute(sql`SELECT status FROM priority_retest_requests`))[0].status);
    const first = await runPriorityRetest(cronDeps as never);
    assert.equal(first.skipped === null && first.l1Bought, 0);
    assert.equal(await statusOf(), "l0_done");
    // The daily batch buys the listing after the request (no request id): not done, the next run tries its own purchase.
    await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at) VALUES (${EP}::uuid, 'settled', now())`);
    // A blind row carrying the id, and a row made for another request: neither counts.
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, blind_until, raw_response_meta)
      VALUES (${EP}::uuid, 'settled', now(), now() + interval '30 days', ${JSON.stringify({ priorityRetestId: reqId })}::jsonb)`);
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, raw_response_meta)
      VALUES (${EP}::uuid, 'settled', now(), ${JSON.stringify({ priorityRetestId: "00000000-0000-4000-8000-0000000000aa" })}::jsonb)`);
    const second = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
    assert.equal(await statusOf(), "l0_done", "other purchases do not make it done");
    assert.equal(batches.length, 2, "it tries its own purchase again");
    // The purchase made for this request (not blind): done, and l1_purchase_id names that row.
    const own = rows(await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, attempted_at, raw_response_meta)
      VALUES (${EP}::uuid, 'settle_failed', now(), ${JSON.stringify({ priorityRetestId: reqId })}::jsonb) RETURNING id`))[0];
    const third = await runPriorityRetest(cronDeps as never);
    assert.deepEqual(third, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
    assert.equal(batches.length, 2);
    const done = rows(await db.execute(sql`SELECT status, l1_purchase_id FROM priority_retest_requests`))[0];
    assert.deepEqual({ ...done }, { status: "done", l1_purchase_id: own.id });
  });
}
