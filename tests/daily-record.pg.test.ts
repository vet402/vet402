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