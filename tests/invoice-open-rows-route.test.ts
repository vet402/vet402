/**
 * Invoice open-rows cron route.
 * Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/invoice-open-rows-route.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleInvoiceOpenRowsCron } from "@/app/api/cron/invoice-open-rows/route";
import { __setDbForTests } from "@/lib/db/client";
import type { InvoiceChainReader } from "@/lib/invoices/types";

const CRON_SECRET = "test-cron-secret-at-least-32-chars-long";

function cronReq(): NextRequest {
  return new NextRequest("https://vet402.com/api/cron/invoice-open-rows", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

const noopReader: InvoiceChainReader = async () => null;

test("flag off: skipped without DB or chain", async () => {
  const prev = process.env.INVOICE_PAGES_ENABLED;
  delete process.env.INVOICE_PAGES_ENABLED;
  process.env.CRON_SECRET = CRON_SECRET;
  let dbCalls = 0;
  __setDbForTests({
    execute: async () => {
      dbCalls++;
      return { rows: [] };
    },
  } as never);
  try {
    const res = await handleInvoiceOpenRowsCron(cronReq(), {
      readChain: async () => {
        throw new Error("chain_should_not_run");
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, skipped: "disabled" });
    assert.equal(dbCalls, 0);
  } finally {
    __setDbForTests(null as never);
    if (prev !== undefined) process.env.INVOICE_PAGES_ENABLED = prev;
  }
});

test("flag on but schema missing: 503", async () => {
  process.env.INVOICE_PAGES_ENABLED = "1";
  process.env.CRON_SECRET = CRON_SECRET;
  __setDbForTests({
    execute: async () => Promise.reject(Object.assign(new Error("relation invoices does not exist"), { code: "42P01" })),
  } as never);
  try {
    const res = await handleInvoiceOpenRowsCron(cronReq(), {
      acquireLease: async () => ({ acquired: true, release: async () => undefined }),
      readChain: noopReader,
    });
    assert.equal(res.status, 503);
  } finally {
    __setDbForTests(null as never);
    delete process.env.INVOICE_PAGES_ENABLED;
  }
});

test("row errors return 500 without nonce in errorRows", async () => {
  process.env.INVOICE_PAGES_ENABLED = "1";
  process.env.CRON_SECRET = CRON_SECRET;
  const sweepRow = {
    invoice_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    invoice_status: "open",
    invoice_paid_tx: null,
    network: "eip155:84532",
    payer: "0x1111111111111111111111111111111111111111",
    nonce: `0x${"01".repeat(32)}`,
    asset: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    pay_to: "0x2222222222222222222222222222222222222222",
    amount_atomic: "500000",
    valid_before: Math.floor(Date.now() / 1000) + 3600,
    bound_payment_key: null,
    auth_state: "received",
    auth_tx: null,
    lease_token: null,
    expires_at: new Date(Date.now() + 3_600_000),
    last_sweep_at: null,
  };
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      if (calls === 1) return { rows: [{ ok: 1 }] };
      if (calls === 2) return { rows: [sweepRow] };
      return { rows: [] };
    },
  };
  try {
    const res = await handleInvoiceOpenRowsCron(cronReq(), {
      db: db as never,
      acquireLease: async () => ({ acquired: true, release: async () => undefined }),
      readChain: noopReader,
      isSellerBlocked: async () => {
        throw new Error("blocked_check_down");
      },
    });
    assert.equal(res.status, 500);
    const body = (await res.json()) as {
      errorRows?: { invoiceId?: string; nonce?: string; message?: string }[];
      errors?: number;
    };
    assert.ok((body.errors ?? 0) >= 1);
    assert.ok(Array.isArray(body.errorRows));
    for (const row of body.errorRows ?? []) {
      assert.ok(row.invoiceId);
      assert.ok(row.message);
      assert.equal("nonce" in row, false);
    }
  } finally {
    delete process.env.INVOICE_PAGES_ENABLED;
  }
});

test("without the cron secret: 403, flag on or off", async () => {
  process.env.CRON_SECRET = CRON_SECRET;
  for (const flag of ["1", ""]) {
    process.env.INVOICE_PAGES_ENABLED = flag;
    const res = await handleInvoiceOpenRowsCron(new NextRequest("https://vet402.com/api/cron/invoice-open-rows"));
    assert.equal(res.status, 403);
  }
  delete process.env.INVOICE_PAGES_ENABLED;
});
