// Paid check against a real Postgres: MPP replay guard and the revenue ledger.
// TEST_DATABASE_URL required — run via npm run test:db.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("paid check DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql/2026-11-30-paid-check.sql"), "utf8")));
    return { db, sql };
  }

  test("a signature is accepted once, and again only after it is released", async () => {
    await setup();
    const { claimMppSignature, releaseMppSignature } = await import("@/lib/paid-check/ledger");
    const sig = `test-sig-${Date.now()}-a`;
    assert.equal(await claimMppSignature(sig), true);
    assert.equal(await claimMppSignature(sig), false);
    await releaseMppSignature(sig);
    assert.equal(await claimMppSignature(sig), true);
  });

  test("20 concurrent claims of one signature: exactly one wins", async () => {
    await setup();
    const { claimMppSignature } = await import("@/lib/paid-check/ledger");
    const sig = `test-sig-${Date.now()}-b`;
    const results = await Promise.all(Array.from({ length: 20 }, () => claimMppSignature(sig)));
    assert.equal(results.filter(Boolean).length, 1);
  });

  test("ledger: one row per tx, own wallets flagged, others external", async () => {
    const { db, sql } = await setup();
    const { recordOveragePayment } = await import("@/lib/paid-check/ledger");
    const own = "0x00000000000000000000000000000000000000aa";
    const ctx = { byNetwork: new Map([["eip155:8453", new Set([own])]]) } as never;
    const t1 = `0x${Date.now().toString(16).padStart(64, "1")}`;
    const t2 = `0x${Date.now().toString(16).padStart(64, "2")}`;
    await recordOveragePayment({ network: "eip155:8453", rail: "x402", payer: own.toUpperCase().replace("0X", "0x"), amountAtomic: "2000", tx: t1 }, ctx);
    await recordOveragePayment({ network: "eip155:8453", rail: "x402", payer: own, amountAtomic: "2000", tx: t1 }, ctx);
    await recordOveragePayment({ network: "eip155:8453", rail: "x402", payer: "0x00000000000000000000000000000000000000bb", amountAtomic: "2000", tx: t2 }, ctx);
    const raw = await db.execute(sql`SELECT tx, is_own_wallet FROM x402_overage_payments WHERE tx IN (${t1}, ${t2}) ORDER BY tx`);
    const rows = (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as { tx: string; is_own_wallet: boolean }[];
    assert.equal(rows.length, 2);
    assert.equal(rows.find((r) => r.tx === t1)?.is_own_wallet, true);
    assert.equal(rows.find((r) => r.tx === t2)?.is_own_wallet, false);
  });
}
