// TEST_DATABASE_URL required.
// createdb vouch_wt_p23_1219 && DATABASE_URL=postgresql://localhost/vouch_wt_p23_1219 npm run db:push -- --force
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("loadProtectOutcomesForHost (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  test("loadProtectOutcomesForHost returns rows for matching origin", async (t) => {
    process.env.DATABASE_URL = TEST_DB;
    const { generateKeyPairSync, createPrivateKey, sign } = await import("node:crypto");
    const { loadProtectOutcomesForHost } = await import("@/lib/protect/outcomes-query");
    const { insertProtectOutcome } = await import("@/lib/protect/outcomes-store");
    const outcomeReport = await import("@/lib/protect/outcome-report");
    const { bodyForOutcomeSignature } = outcomeReport;
    type OrderOutcomeReport = outcomeReport.OrderOutcomeReport;
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");

    function signReport(report: OrderOutcomeReport, privateKeyDer: Buffer): OrderOutcomeReport {
      const body = bodyForOutcomeSignature(report);
      const sig = sign(
        null,
        Buffer.from(body, "utf8"),
        createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" }),
      );
      return { ...report, signature: `0x${sig.toString("hex")}` };
    }

    const { privateKey } = generateKeyPairSync("ed25519");
    const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
    const hash = "0x" + randomBytes(32).toString("hex");
    const idem = "0x" + randomBytes(32).toString("hex");
    const report = signReport(
      {
        type: "protect_outcome.v1",
        idempotencyKey: idem,
        paymentInfoHash: hash,
        itemIndex: null,
        batchId: 0,
        lane: "lite",
        chain: "eip155:8453",
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        receiver: "0x1111111111111111111111111111111111111111",
        origin: "attest-host.example",
        amount: "1000000",
        verdict: "pass",
        reasonCodes: [],
        captureTxHash: null,
        voidTxHash: null,
        decidedAt: new Date().toISOString(),
        affiliated: false,
        keyId: "test",
        signature: "0x" + "00".repeat(64),
      },
      der,
    );
    const ins = await insertProtectOutcome(report);
    assert.equal(ins.ok, true);
    t.after(async () => {
      const db = getDb();
      if (db) await db.execute(sql`DELETE FROM protect_outcomes WHERE idempotency_key = ${report.idempotencyKey}`);
    });
    const loaded = await loadProtectOutcomesForHost("attest-host.example");
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.ok(loaded.rows.some((r) => r.paymentInfoHash.toLowerCase() === hash.toLowerCase()));
  });
}