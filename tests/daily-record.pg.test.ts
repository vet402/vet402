// DB 統合: 日次 ML-DSA 署名・API・証明・cron（2026-12-31）。
// createdb -T vouch_test cur_pqdaily && TEST_DATABASE_URL=postgres://localhost/cur_pqdaily npx tsx --test --test-concurrency=2 tests/daily-record.pg.test.ts
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

function applyDailyRecordSignaturesSql(dbUrl: string) {
  execFileSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-31-daily-record-signatures.sql")], {
    stdio: "pipe",
  });
}

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("daily record pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  applyDailyRecordSignaturesSql(TEST_DB);

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(
      sql`TRUNCATE daily_record_signatures, purchase_receipts, ledger_anchors, x402_l1_purchases, x402_endpoints, ip_rate_limits`,
    );
    delete process.env.VET402_DAILY_RECORD_MLDSA_KEY;
    const { resetDailyRecordSigningCacheForTests } = await import("@/lib/signing/daily-record");
    resetDailyRecordSigningCacheForTests();
  });

  async function mldsaEnv() {
    const { mldsa65SupportedInNode } = await import("@/lib/signing/daily-record");
    if (!mldsa65SupportedInNode()) return null;
    const { privateKey } = generateKeyPairSync("ml-dsa-65");
    process.env.VET402_DAILY_RECORD_MLDSA_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const { resetDailyRecordSigningCacheForTests } = await import("@/lib/signing/daily-record");
    resetDailyRecordSigningCacheForTests();
    return true;
  }

  test("表が無いとき signMissingDailyRecords と signature GET は何もしない／404 not_signed", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS daily_record_signatures CASCADE`);
    const { signMissingDailyRecords, readDailyRecordSignature } = await import("@/lib/signing/daily-record");
    assert.deepEqual(await signMissingDailyRecords(db), { signed: [], skipped: [], unsigned: [] });
    assert.equal(await readDailyRecordSignature(db, "2026-12-10"), "missing_table");
    const { GET } = await import("@/app/api/v1/observatory/anchors/signature/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/observatory/anchors/signature?day=2026-12-10"));
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error, "not_signed");
    applyDailyRecordSignaturesSql(TEST_DB);
  });

  test("封印済み日に署名し API と well-known を返す", async () => {
    if (!(await mldsaEnv())) {
      assert.fail("ML-DSA-65 requires Node 24.7+");
    }
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE daily_record_signatures, purchase_receipts, ledger_anchors, x402_l1_purchases, x402_endpoints`,
    );
    const payload = '{"v":1,"day":"2026-12-10","rows":[]}';
    const prev = null;
    const { createHash } = await import("node:crypto");
    const root = createHash("sha256").update("genesis").update("\n").update(payload).digest("hex");
    await db.execute(
      sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload) VALUES ('2026-12-10', ${root}, ${prev}, 0, ${payload})`,
    );
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    const out = await signMissingDailyRecords(db);
    assert.equal(out.signed.length, 1);
    const { GET: sigGET } = await import("@/app/api/v1/observatory/anchors/signature/route");
    const sigRes = await sigGET(new NextRequest("http://localhost/api/v1/observatory/anchors/signature?day=2026-12-10"));
    assert.equal(sigRes.status, 200);
    const sigBody = await sigRes.json();
    assert.equal(sigBody.alg, "ML-DSA-65");
    assert.match(sigBody.message, /vet402-daily-record\.v1/);
    const { GET: keysGET } = await import("@/app/.well-known/vet402-daily-record-keys.json/route");
    const keys = await keysGET();
    const keysBody = await keys.json();
    assert.equal(keysBody.keys.length, 1);
    const second = await signMissingDailyRecords(db);
    assert.equal(second.signed.length, 0);
  });

  test("daily_record_signatures の UPDATE は trigger で拒否される", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const payload = '{"v":1}';
    const { createHash } = await import("node:crypto");
    const root = createHash("sha256").update("genesis").update("\n").update(payload).digest("hex");
    await db.execute(sql`TRUNCATE daily_record_signatures, ledger_anchors`);
    await db.execute(
      sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload) VALUES ('2026-12-11', ${root}, NULL, 0, ${payload})`,
    );
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    const signed = await signMissingDailyRecords(db);
    assert.equal(signed.signed.length, 1, JSON.stringify(signed));
    const rows = await db.execute(sql`SELECT 1 FROM daily_record_signatures WHERE day = '2026-12-11'`);
    const n = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows).length;
    assert.equal(n, 1);
    await assert.rejects(async () => {
      await db.execute(sql`UPDATE daily_record_signatures SET message = 'x' WHERE day = '2026-12-11'`);
    });
  });

  const today = () => new Date().toISOString().slice(0, 10);

  async function seedTwoReceipts() {
    const { privateKey } = generateKeyPairSync("ed25519");
    process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE daily_record_signatures, purchase_receipts, ledger_anchors, x402_l1_purchases, x402_endpoints, ip_rate_limits`,
    );
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "pqdaily.example/api",
        resourceUrl: "https://pqdaily.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"d".repeat(40)}`,
      })
      .returning();
    const day = today();
    const at = new Date();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const [row] = await db
        .insert(schema.x402L1Purchases)
        .values({
          endpointId: ep.id,
          status: "settled",
          network: "eip155:8453",
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          payTo: `0x${"d".repeat(40)}`,
          amountUnits: "1000",
          spentUnits: "1000",
          payer: `0x${"e".repeat(40)}`,
          txHash: `0x${String(i + 3).repeat(64)}`,
          httpStatusPaid: 200,
          payloadNonEmpty: true,
          contentTypeMatch: true,
          attemptedAt: new Date(at.getTime() + i * 60_000),
          settlementVerified: true,
        })
        .returning();
      ids.push(row.id);
    }
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const issued = await issuePurchaseReceipts(db);
    assert.equal(issued.issued, 2);
    return { db, sql, purchaseId: ids[0], ids, day };
  }

  test("12/10 より前: 署名が無いと not_covered、署名後は ok・merkle_root_in_payload false", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { db, purchaseId, day } = await seedTwoReceipts();
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    const { anchorDay } = await import("@/lib/observatory/anchors");
    const { readInclusionProof } = await import("@/lib/receipts/inclusion-proof-store");
    const { signMissingDailyRecords, parseDailyRecordMessage } = await import("@/lib/signing/daily-record");
    setMerkleRootLineFromDayForTests("2099-01-01");
    try {
      await anchorDay(day);
      const before = await readInclusionProof(db, purchaseId);
      assert.deepEqual(before, { status: "not_covered", day });
      const signed = await signMissingDailyRecords(db);
      assert.equal(signed.signed.length, 1);
      const after = await readInclusionProof(db, purchaseId);
      assert.equal(after.status, "ok");
      if (after.status !== "ok") return;
      assert.equal(after.bundle.merkle_root_in_payload, false);
      assert.ok(after.bundle.daily_signature_url?.includes("/anchors/signature"));
      const row = await readInclusionProof(db, purchaseId);
      assert.equal(row.status, "ok");
      const { readDailyRecordSignature } = await import("@/lib/signing/daily-record");
      const sig = await readDailyRecordSignature(db, day);
      assert.ok(sig && sig !== "missing_table");
      const parsed = parseDailyRecordMessage(sig.message);
      assert.equal(parsed?.merkle_root, after.bundle.merkle_root);
    } finally {
      setMerkleRootLineFromDayForTests(undefined);
    }
  });

  test("12/10 以降: merkle_root_in_payload true、署名の有無で daily_signature_url だけ変わる", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { db, purchaseId, day } = await seedTwoReceipts();
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    const { anchorDay } = await import("@/lib/observatory/anchors");
    const { readInclusionProof } = await import("@/lib/receipts/inclusion-proof-store");
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    setMerkleRootLineFromDayForTests(day);
    try {
      await anchorDay(day);
    } finally {
      setMerkleRootLineFromDayForTests(undefined);
    }
    const unsigned = await readInclusionProof(db, purchaseId);
    assert.equal(unsigned.status, "ok");
    if (unsigned.status !== "ok") return;
    assert.equal(unsigned.bundle.merkle_root_in_payload, true);
    assert.equal(unsigned.bundle.daily_signature_url, null);
    await signMissingDailyRecords(db);
    const signed = await readInclusionProof(db, purchaseId);
    assert.equal(signed.status, "ok");
    if (signed.status !== "ok") return;
    assert.equal(signed.bundle.merkle_root_in_payload, true);
    assert.ok(signed.bundle.daily_signature_url?.includes("/anchors/signature"));
    const { proof, merkle_root, leaf_count, receipt } = unsigned.bundle;
    assert.deepEqual(
      { proof, merkle_root, leaf_count, receipt: receipt.receipt_sha256 },
      {
        proof: signed.bundle.proof,
        merkle_root: signed.bundle.merkle_root,
        leaf_count: signed.bundle.leaf_count,
        receipt: signed.bundle.receipt.receipt_sha256,
      },
    );
  });

  test("signMissingDailyRecords: 1日が壊れても他は署名・INSERT 失敗も他は署名", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const days = ["2026-12-07", "2026-12-08", "2026-12-09"] as const;
    await db.execute(sql`TRUNCATE daily_record_signatures, ledger_anchors`);
    const { createHash } = await import("node:crypto");
    let prev: string | null = null;
    for (const day of days) {
      const payload = `{"v":1,"day":"${day}"}`;
      const root: string = createHash("sha256").update(prev ?? "genesis").update("\n").update(payload).digest("hex");
      await db.execute(
        sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload) VALUES (${day}, ${root}, ${prev}, 0, ${payload})`,
      );
      prev = root;
    }
    const day08 = await db.execute(sql`SELECT sealed_payload, prev_root FROM ledger_anchors WHERE day = '2026-12-08'`);
    const rows08 = (Array.isArray(day08) ? day08 : ((day08 as { rows?: unknown[] }).rows ?? [])) as {
      sealed_payload: string;
      prev_root: string | null;
    }[];
    const row08 = rows08[0];
    const goodRoot08 = createHash("sha256")
      .update(row08.prev_root ?? "genesis")
      .update("\n")
      .update(row08.sealed_payload)
      .digest("hex");
    const badRoot = createHash("sha256").update("wrong").digest("hex");
    await db.execute(sql`UPDATE ledger_anchors SET root_hash = ${badRoot} WHERE day = '2026-12-08'`);
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    const first = await signMissingDailyRecords(db, 10);
    assert.deepEqual(first.signed.sort(), ["2026-12-07", "2026-12-09"]);
    assert.equal(first.unsigned.find((u) => u.day === "2026-12-08")?.reason, "sealed_payload_root_mismatch");

    await db.execute(sql`UPDATE ledger_anchors SET root_hash = ${goodRoot08} WHERE day = '2026-12-08'`);
    await db.execute(sql`TRUNCATE daily_record_signatures`);
    await db.execute(sql`DROP FUNCTION IF EXISTS daily_record_signatures_block_insert_test() CASCADE`);
    await db.execute(sql`
      CREATE FUNCTION daily_record_signatures_block_insert_test() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'daily_record_signatures test insert blocked';
      END;
      $$ LANGUAGE plpgsql
    `);
    await db.execute(sql`
      CREATE TRIGGER daily_record_signatures_block_test
      BEFORE INSERT ON daily_record_signatures
      FOR EACH ROW WHEN (NEW.day = '2026-12-09')
      EXECUTE FUNCTION daily_record_signatures_block_insert_test()
    `);
    try {
      const second = await signMissingDailyRecords(db, 10);
      assert.deepEqual(second.signed.sort(), ["2026-12-07", "2026-12-08"]);
      assert.equal(second.unsigned.some((u) => u.day === "2026-12-09"), true);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS daily_record_signatures_block_test ON daily_record_signatures`);
      await db.execute(sql`DROP FUNCTION IF EXISTS daily_record_signatures_block_insert_test() CASCADE`);
    }
  });

  test("sealed_payload が null の日は署名されない", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE daily_record_signatures, ledger_anchors`);
    await db.execute(
      sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload) VALUES ('2026-12-12', ${"f".repeat(64)}, NULL, 0, NULL)`,
    );
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    const out = await signMissingDailyRecords(db);
    assert.equal(out.signed.length, 0);
    assert.equal(out.unsigned.length, 0);
  });

  test("daily_record_signatures の DELETE は trigger で拒否される", async () => {
    if (!(await mldsaEnv())) assert.fail("ML-DSA-65 requires Node 24.7+");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const payload = '{"v":1}';
    const { createHash } = await import("node:crypto");
    const root = createHash("sha256").update("genesis").update("\n").update(payload).digest("hex");
    await db.execute(sql`TRUNCATE daily_record_signatures, ledger_anchors`);
    await db.execute(
      sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload) VALUES ('2026-12-13', ${root}, NULL, 0, ${payload})`,
    );
    const { signMissingDailyRecords } = await import("@/lib/signing/daily-record");
    assert.equal((await signMissingDailyRecords(db)).signed.length, 1);
    await assert.rejects(async () => {
      await db.execute(sql`DELETE FROM daily_record_signatures WHERE day = '2026-12-13'`);
    });
  });

  test("metrics rollup cron は署名失敗でも 200 を返す", async () => {
    const { setMetricsRollupE6DepsForTests, GET } = await import("@/app/api/cron/metrics-rollup/route");
    const anchorDay = { status: "unchanged" as const, day: "2026-01-01", rootHash: "abc", entryCount: 0 };
    setMetricsRollupE6DepsForTests({
      metricsRollupCronRollups: async () => ({ lookbackDays: 14, days: [], driftDaysRecomputed: [] }),
      anchorThrough: async () => [anchorDay],
      signMissingDailyRecords: async () => {
        throw new Error("daily sign blew up");
      },
    });
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-cron-secret";
    try {
      const res = await GET(
        new NextRequest("http://localhost/api/cron/metrics-rollup", {
          headers: { authorization: "Bearer test-cron-secret" },
        }),
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.deepEqual(body.anchor, anchorDay);
    } finally {
      setMetricsRollupE6DepsForTests(null);
      if (prev === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prev;
    }
  });
}