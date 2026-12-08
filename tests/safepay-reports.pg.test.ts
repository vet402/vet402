// SAFE_PAY B4 on a real database (2026-12-06). TEST_DATABASE_URL=postgres://<local>/vt_safepay
//   1. Before scripts/sql/2026-12-06-safepay-reports.sql: the route answers 503 not_accepting_yet and the seller
//      reader says not_open. Nothing fails.
//   2. After it: one count per transaction, and the seller reader returns delivered and not delivered counts.
// The chain read is a fake and the signer is a generated test key. No network, no money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyTypedData } from "viem";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("safepay reports pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  const PAY_TO = "0x00000000000000000000000000000000000000aa";
  const ZERO = `0x${"0".repeat(64)}`;

  async function receiptFor(tx: string, delivered: boolean, resource = "https://seller-pg.example/v1/q") {
    const { SAFE_PAY_RECEIPT_DOMAIN, SAFE_PAY_RECEIPT_TYPES, SAFE_PAY_RECEIPT_PRIMARY_TYPE } = await import("@/lib/safepay-reports/receipt-shape");
    const acct = privateKeyToAccount(generatePrivateKey());
    const message = {
      resource, method: "GET", network: "eip155:8453", asset: "", payTo: PAY_TO,
      amount: "10000", payer: acct.address, txHash: tx, challengeSha256: ZERO, responseStatus: delivered ? 200 : 500,
      bodySha256: ZERO, verdict: "ALLOW", delivered, issuedAt: 1_765_000_000,
    };
    const typed = {
      domain: { ...SAFE_PAY_RECEIPT_DOMAIN }, types: SAFE_PAY_RECEIPT_TYPES, primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
      message: { ...message, payer: message.payer as `0x${string}`, challengeSha256: ZERO as `0x${string}`, bodySha256: ZERO as `0x${string}`, responseStatus: BigInt(message.responseStatus), issuedAt: BigInt(message.issuedAt) },
    } as const;
    return { version: 1, domain: SAFE_PAY_RECEIPT_DOMAIN, primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE, message, signature: await acct.signTypedData(typed) };
  }

  test("before the migration: route 503 not_accepting_yet, reader not_open", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS safepay_reports`);
    await db.execute(sql`DROP TABLE IF EXISTS priority_retest_requests`);
    const { POST } = await import("@/app/api/v1/safepay/reports/route");
    const receipt = await receiptFor(`0x${"11".repeat(32)}`, true);
    const res = await POST(new NextRequest("https://vet402.com/api/v1/safepay/reports", {
      method: "POST", body: JSON.stringify({ receipt }), headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
    }));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { counted: false, reason: "not_accepting_yet" });
    const { safepayReportCountsForHost } = await import("@/lib/safepay-reports/read");
    assert.equal(await safepayReportCountsForHost(db, "seller-pg.example"), "not_open");
  });

  test("after the migration: one count per tx, and the seller counts", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    // postgres-js runs a multi-statement text without its own BEGIN/COMMIT (psql runs the file as written).
    const file = readFileSync(join(process.cwd(), "scripts/sql/2026-12-06-safepay-reports.sql"), "utf8")
      .split("\n")
      .filter((l) => !/^(BEGIN|COMMIT);$/.test(l.trim()) && !/^SET LOCAL/.test(l.trim()))
      .join("\n");
    await db.execute(sql.raw(file));
    await db.execute(sql.raw(file)); // safe to re-run
    await db.execute(sql`TRUNCATE safepay_reports`);
    const { processSafePayReport } = await import("@/lib/safepay-reports/intake");
    const { SAFE_PAY_RECEIPT_DOMAIN, SAFE_PAY_RECEIPT_TYPES, SAFE_PAY_RECEIPT_PRIMARY_TYPE } = await import("@/lib/safepay-reports/receipt-shape");
    const deps = {
      db,
      isOwnPayer: async () => false,
      eoaSignatureValid: async (r: import("@/lib/safepay-reports/receipt-shape").SafePayReceiptIn) => {
        const m = r.message;
        return verifyTypedData({
          address: m.payer as `0x${string}`,
          domain: { ...SAFE_PAY_RECEIPT_DOMAIN }, types: SAFE_PAY_RECEIPT_TYPES, primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
          message: { ...m, payer: m.payer as `0x${string}`, challengeSha256: m.challengeSha256 as `0x${string}`, bodySha256: m.bodySha256 as `0x${string}`, responseStatus: BigInt(m.responseStatus), issuedAt: BigInt(m.issuedAt) },
          signature: r.signature as `0x${string}`,
        });
      },
      readChain: async (_n: string, _tx: string, payer: string) => ({ state: "confirmed" as const, block: "7", from: payer, to: PAY_TO, asset: null, amount: "10000" }),
    };
    const a = await receiptFor(`0x${"22".repeat(32)}`, true);
    const b = await receiptFor(`0x${"33".repeat(32)}`, false);
    assert.equal((await processSafePayReport({ receipt: a }, deps as never)).body.counted, true);
    assert.equal((await processSafePayReport({ receipt: a }, deps as never)).body.reason, "duplicate_tx");
    assert.equal((await processSafePayReport({ receipt: b }, deps as never)).body.counted, true);
    const { safepayReportCountsForHost } = await import("@/lib/safepay-reports/read");
    assert.deepEqual(await safepayReportCountsForHost(db, "seller-pg.example"), { delivered: 1, notDelivered: 1, resultUnseen: 0 });
    const cols = (await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'safepay_reports'`)) as unknown as { column_name: string }[];
    const names = (Array.isArray(cols) ? cols : (cols as unknown as { rows: { column_name: string }[] }).rows).map((c) => c.column_name);
    assert.ok(!names.includes("payer"), "no payer column");
  });

  // 2026-12-08 privacy D6: 買い手のクエリ・#・userinfo は保存しない。署名は原文（クエリつき）に対して確かめる。
  test("resource_url is stored without query, fragment or userinfo", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE safepay_reports`);
    const { processSafePayReport } = await import("@/lib/safepay-reports/intake");
    const { SAFE_PAY_RECEIPT_DOMAIN, SAFE_PAY_RECEIPT_TYPES, SAFE_PAY_RECEIPT_PRIMARY_TYPE } = await import("@/lib/safepay-reports/receipt-shape");
    const deps = {
      db,
      isOwnPayer: async () => false,
      eoaSignatureValid: async (r: import("@/lib/safepay-reports/receipt-shape").SafePayReceiptIn) => {
        const m = r.message;
        return verifyTypedData({
          address: m.payer as `0x${string}`,
          domain: { ...SAFE_PAY_RECEIPT_DOMAIN }, types: SAFE_PAY_RECEIPT_TYPES, primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
          message: { ...m, payer: m.payer as `0x${string}`, challengeSha256: m.challengeSha256 as `0x${string}`, bodySha256: m.bodySha256 as `0x${string}`, responseStatus: BigInt(m.responseStatus), issuedAt: BigInt(m.issuedAt) },
          signature: r.signature as `0x${string}`,
        });
      },
      readChain: async (_n: string, _tx: string, payer: string) => ({ state: "confirmed" as const, block: "7", from: payer, to: PAY_TO, asset: null, amount: "10000" }),
    };
    const r = await receiptFor(`0x${"44".repeat(32)}`, true, "https://buyer:secret@seller-pg.example/v1/q?email=a%40b.example&token=xyz#frag");
    const out = await processSafePayReport({ receipt: r }, deps as never);
    assert.equal(out.body.counted, true, JSON.stringify(out.body));
    const raw = await db.execute(sql`SELECT resource_url, host FROM safepay_reports`);
    const got = (Array.isArray(raw) ? raw : (raw as unknown as { rows: Record<string, unknown>[] }).rows) as Record<string, unknown>[];
    assert.deepEqual(got.map((x) => [x.resource_url, x.host]), [["https://seller-pg.example/v1/q", "seller-pg.example"]]);
  });

  test("202 と答えなし（SDK が 0 を署名）の報告は notDelivered に入れず resultUnseen に数える（2026-12-08.1）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`DELETE FROM safepay_reports WHERE host = 'unseen-pg.example'`);
    const row = (n: number, delivered: boolean, responseStatus: number) => ({
      network: "eip155:8453",
      txHash: `0x${n.toString(16).padStart(64, "e")}`,
      host: "unseen-pg.example",
      resourceUrl: "https://unseen-pg.example/api",
      payTo: `0x${"c".repeat(40)}`,
      amount: "10000",
      delivered,
      responseStatus,
      receiptSha256: "0".repeat(64),
      verifyMethod: "ecdsa",
    });
    await db.insert(schema.safepayReports).values([row(1, true, 200), row(2, false, 202), row(3, false, 0), row(4, false, 500)]);
    const { safepayReportCountsForHost, deliveryProofReportsText } = await import("@/lib/safepay-reports/read");
    const counts = await safepayReportCountsForHost(db, "unseen-pg.example");
    assert.deepEqual(counts, { delivered: 1, notDelivered: 1, resultUnseen: 2 });
    assert.match(deliveryProofReportsText(counts), /1 delivered and 1 not delivered, and 2 where the seller answered 202 Accepted or gave no answer/);
  });
}
