// paid/find on the real payment_authorizations table (local disposable Postgres).
// TEST_DATABASE_URL required — run via npm run test:db.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("paid find pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const SQL_FILES = [
    "2026-11-30-paid-check.sql",
    "2026-12-11-ledger-payment-key.sql",
    "2026-12-11-payment-core.sql",
    "2026-12-12-payment-core-released-resend.sql",
    "2026-12-12-paid-find-product.sql",
    "2026-10-07-client-usage-daily.sql",
  ];

  const applySql = () => {
    for (const f of SQL_FILES) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
    }
  };

  const PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
  const TX = "0x" + "cd".repeat(32);
  const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
  const TYPES = {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  } as const;

  const HIT = {
    basis: "q",
    input: "weather",
    query_terms: ["weather"],
    alternatives: [
      {
        url: "https://other.example/weather",
        delivered_30d: 8,
        paid_attempts_30d: 10,
        result_unseen_30d: 0,
        delivered_rate_pct: 80,
        record_url: "https://vet402.com/observatory/e/abc",
      },
    ],
  };

  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = {
      PAID_CHECK_BASE_PAYTO: process.env.PAID_CHECK_BASE_PAYTO,
      CDP_API_KEY_ID: process.env.CDP_API_KEY_ID,
      CDP_API_KEY_SECRET: process.env.CDP_API_KEY_SECRET,
    };
    process.env.PAID_CHECK_BASE_PAYTO = PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function signed(nonce: string) {
    const { USDC, b64json } = await import("@/lib/x402/base-usdc");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const auth = {
      from: payer.address,
      to: PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: nonce as `0x${string}`,
    };
    const signature = await payer.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
      types: TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: auth.from,
        to: auth.to,
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce,
      },
    });
    const payment = {
      x402Version: 2 as const,
      accepted: {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: "2000",
        asset: USDC,
        payTo: PAYTO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
      payload: { signature, authorization: auth },
    };
    return { payment, header: b64json(payment) };
  }

  function mockFacilitator() {
    return mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
      if (u.pathname.endsWith("/verify")) {
        return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: payer.address }), { status: 200 });
    });
  }

  test("a settled paid find is a paid_find row and an empty find does not settle", async () => {
    applySql();
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { handlePaidFind } = await import("@/lib/paid-find/handler");
    const { notePaidFindUsage } = await import("@/lib/paid-find/usage");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const db = getDb()!;
    const store = createPgPaymentStore(db);
    const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];
    const fx = mockFacilitator();
    const tasks: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => tasks.push(task));
    try {
      // Rows cannot be deleted. A fixed nonce from an earlier run is a different signature, which is 409.
      const nonce = `0x${randomBytes(32).toString("hex")}`;
      const { header } = await signed(nonce);
      const req = new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", {
        headers: { "PAYMENT-SIGNATURE": header },
      });
      const res = await handlePaidFind(req, {
        paymentStore: store,
        handleFind: async () => new Response(JSON.stringify(HIT), { status: 200, headers: { "content-type": "application/json" } }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(res.headers.get("X-Payment-Status"), "settled");
      const got = rowsOf(
        await db.execute(sql`
          SELECT product, state, value_atomic::text AS value
          FROM payment_authorizations
          WHERE nonce = ${nonce.toLowerCase()} AND payer = ${payer.address.toLowerCase()}`),
      );
      assert.equal(got[0]?.product, "paid_find");
      assert.equal(got[0]?.state, "settled");
      assert.equal(got[0]?.value, "2000");

      const emptyNonce = `0x${randomBytes(32).toString("hex")}`;
      const empty = await signed(emptyNonce);
      const emptyRes = await handlePaidFind(
        new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", { headers: { "PAYMENT-SIGNATURE": empty.header } }),
        {
          paymentStore: store,
          handleFind: async () => new Response(JSON.stringify({ ...HIT, alternatives: [] }), { status: 200 }),
        },
      );
      assert.equal(emptyRes.status, 200);
      assert.equal((await emptyRes.json()).charged, false);
      const emptyRows = rowsOf(
        await db.execute(sql`SELECT count(*)::int AS n FROM payment_authorizations WHERE nonce = ${emptyNonce.toLowerCase()}`),
      );
      assert.equal(emptyRows[0]?.n, 0);

      const before = rowsOf(
        await db.execute(sql`SELECT coalesce(sum(count), 0)::int AS n FROM client_usage_daily WHERE route = 'paid:find'`),
      )[0]?.n;
      notePaidFindUsage(new Headers({ "user-agent": "curl/8.0" }), 200);
      assert.equal(tasks.length, 1);
      await tasks[0]!();
      const after = rowsOf(
        await db.execute(sql`SELECT coalesce(sum(count), 0)::int AS n FROM client_usage_daily WHERE route = 'paid:find'`),
      )[0]?.n;
      assert.equal(Number(after), Number(before) + 1);
    } finally {
      fx.mock.restore();
      setAfterResponseSchedulerForTest(null);
    }
  });

  test("the same signature on postgres returns the saved payment response and does not settle again", async () => {
    applySql();
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { handlePaidFind } = await import("@/lib/paid-find/handler");
    const db = getDb()!;
    const store = createPgPaymentStore(db);
    let settles = 0;
    const fx = mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
      if (u.pathname.endsWith("/verify")) {
        return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      }
      settles += 1;
      return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: payer.address }), { status: 200 });
    });
    try {
      const nonce = `0x${randomBytes(32).toString("hex")}`;
      const { header } = await signed(nonce);
      const req = new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", { headers: { "PAYMENT-SIGNATURE": header } });
      const deps = {
        paymentStore: store,
        paymentResolver: null,
        handleFind: async () => new Response(JSON.stringify(HIT), { status: 200, headers: { "content-type": "application/json" } }),
      };
      const first = await handlePaidFind(req, deps);
      assert.equal(first.status, 200);
      const saved = first.headers.get("PAYMENT-RESPONSE");
      const second = await handlePaidFind(req, deps);
      assert.equal(second.status, 200);
      assert.equal(second.headers.get("X-Payment-Status"), "already_settled");
      assert.equal(second.headers.get("PAYMENT-RESPONSE"), saved);
      assert.equal(second.headers.get("PAYMENT-REQUIRED"), null);
      assert.deepEqual(await second.json(), HIT);
      assert.equal(settles, 1);
      const rows = (await db.execute(sql`
        SELECT state, payment_response IS NOT NULL AS has_receipt
        FROM payment_authorizations
        WHERE nonce = ${nonce.toLowerCase()} AND payer = ${payer.address.toLowerCase()}`)) as { rows?: { state: string; has_receipt: boolean }[] } | { state: string; has_receipt: boolean }[];
      const got = (Array.isArray(rows) ? rows : rows.rows) ?? [];
      assert.equal(got.length, 1);
      assert.equal(got[0]?.state, "settled");
      assert.equal(got[0]?.has_receipt, true);
    } finally {
      fx.mock.restore();
    }
  });
}
