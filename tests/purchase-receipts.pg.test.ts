// ============================================================
// purchase_receipt.v1 の DB 統合試験（2026-11-30 A-L4）。
// Run: TEST_DATABASE_URL=postgres://localhost/vt_tenc_receipts \
//   npx tsx --test --test-concurrency=1 --test-force-exit tests/purchase-receipts.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

const rowsOf = <T>(raw: unknown) =>
  (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];

if (!TEST_DB) {
  test("purchase receipts pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  function useTestKey(): void {
    const { privateKey } = generateKeyPairSync("ed25519");
    process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  }

  async function seed() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, purchase_receipts, ledger_anchors, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "receipts.example/api/quote",
        resourceUrl: "https://receipts.example/api/quote",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"c".repeat(40)}`,
      })
      .returning();
    const at = new Date("2026-12-01T12:00:00.000Z");
    const [settled] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: ep.id,
        status: "settled",
        network: "eip155:8453",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: `0x${"c".repeat(40)}`,
        amountUnits: "1000",
        spentUnits: "1000",
        payer: `0x${"a".repeat(40)}`,
        txHash: `0x${"1".repeat(64)}`,
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        contentTypeMatch: true,
        attemptedAt: at,
        settlementVerified: true,
        paymentPayload: { x402Version: 2, accepted: { scheme: "exact" }, payload: { signature: "0xsecret" } },
        rawResponseMeta: { responseSha256: "b".repeat(64), responseBytes: 42 },
      })
      .returning();
    const [failed] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: ep.id,
        status: "settle_failed",
        network: "eip155:8453",
        payTo: `0x${"c".repeat(40)}`,
        amountUnits: "1000",
        spentUnits: "1000",
        payer: `0x${"a".repeat(40)}`,
        attemptedAt: new Date(at.getTime() + 60_000),
      })
      .returning();
    // 途中の状態と、受領証を出す日より前の行には出さない。
    await db.insert(schema.x402L1Purchases).values([
      { endpointId: ep.id, status: "in_flight", attemptedAt: new Date(at.getTime() + 120_000) },
      { endpointId: ep.id, status: "settle_claimed", attemptedAt: new Date(at.getTime() + 180_000) },
      { endpointId: ep.id, status: "settled", attemptedAt: new Date("2026-11-30T23:59:59.000Z"), spentUnits: "1000" },
    ]);
    return { db, sql, settledId: settled.id, failedId: failed.id };
  }

  test("発行: 出す status の行だけに 1 件ずつ・同じ状態では出し直さない・状態が変わったら supersedes で継ぐ", async () => {
    useTestKey();
    const { resetResponseSigningCacheForTests, getResponseSigningJwks } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts, listPurchaseReceiptsByPurchase } = await import("@/lib/receipts/purchase-receipt-store");
    const { verifyPurchaseReceipt } = await import("@/lib/receipts/purchase-receipt");
    const { db, sql, settledId, failedId } = await seed();
    let tick = Date.parse("2026-12-02T01:00:00.000Z");
    const clock = () => new Date((tick += 1000));

    const first = await issuePurchaseReceipts(db, { now: clock });
    assert.equal(first.status, "ok");
    assert.equal(first.scanned, 2, "settled と settle_failed の 2 行だけ（in_flight・settle_claimed・12/1 より前は出さない）");
    assert.equal(first.issued, 2);

    const again = await issuePurchaseReceipts(db, { now: clock });
    assert.deepEqual([again.issued, again.unchanged], [0, 2], "同じ状態では出し直さない");

    const listed = await listPurchaseReceiptsByPurchase(db, settledId);
    assert.ok(Array.isArray(listed) && listed.length === 1);
    const r = listed[0];
    assert.equal(r.receipt.resource_key, "receipts.example/api/quote");
    assert.equal(r.receipt.scheme, null, "署名した支払いの中身からは読まない");
    assert.equal(r.receipt.amount_paid, "1000");
    assert.equal(r.receipt.response_sha256, "b".repeat(64));
    assert.equal(r.receipt.response_bytes, 42);
    assert.equal(r.receipt.response_basis, "full_body");
    assert.equal(r.receipt.delivery, "delivered");
    assert.equal(r.receipt.outcome, "settled");
    assert.deepEqual(r.receipt.tx_ref, { kind: "tx", value: `0x${"1".repeat(64)}` });
    assert.equal(r.receipt.attempted_at, "2026-12-01T12:00:00.000000Z");
    assert.equal(r.anchor.day, "2026-12-02");
    assert.ok(!JSON.stringify(r).includes("0xsecret"), "支払いペイロードの中身を出さない");
    assert.deepEqual(verifyPurchaseReceipt(r, getResponseSigningJwks()), { ok: true, kid: r.signature.kid });

    // 遅れて決済を見つけた（recover-late → verify）: settle_failed が settled になる。
    await db.execute(sql`
      UPDATE x402_l1_purchases SET status = 'settled', tx_hash = ${`0x${"2".repeat(64)}`}, http_status_paid = 200, payload_non_empty = true
      WHERE id = ${failedId}::uuid`);
    const third = await issuePurchaseReceipts(db, { now: clock });
    assert.deepEqual([third.issued, third.superseded, third.unchanged], [1, 1, 1]);
    const chain = await listPurchaseReceiptsByPurchase(db, failedId);
    assert.ok(Array.isArray(chain) && chain.length === 2);
    assert.equal(chain[0].receipt.outcome, "settled");
    assert.equal(chain[0].receipt.supersedes, chain[1].receipt_sha256);
    assert.equal(chain[1].receipt.outcome, "settle_failed");
    assert.equal(chain[1].receipt.amount_paid, "0");
  });

  test("同じ前の受領証は 1 本しか継げない（2 本同時に走っても二重にならない）", async () => {
    useTestKey();
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const { db, sql, settledId } = await seed();
    const [a, b] = await Promise.all([issuePurchaseReceipts(db), issuePurchaseReceipts(db)]);
    assert.equal(a.issued + b.issued, 2);
    const n = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM purchase_receipts`));
    assert.equal(n[0].n, 2);
    // 表の約束そのもの: 同じ購入・同じ前の受領証（初回は NULL）の 2 本目は入らない。
    await assert.rejects(
      db.execute(sql`
        INSERT INTO purchase_receipts (receipt_sha256, purchase_id, state_sha256, issued_at, receipt_jcs, kid, sig, supersedes)
        VALUES (${"f".repeat(64)}, ${settledId}::uuid, 'x', now(), '{}', 'k', 's', NULL)`),
    );
    // 古い読みのまま継ごうとした実行は raced に数え、例外にしない。
    const { isUniqueViolationError } = await import("@/lib/db/pg-errors");
    let caught: unknown = null;
    try {
      await db.execute(sql`
        INSERT INTO purchase_receipts (receipt_sha256, purchase_id, state_sha256, issued_at, receipt_jcs, kid, sig, supersedes)
        VALUES (${"e".repeat(64)}, ${settledId}::uuid, 'x', now(), '{}', 'k', 's', NULL)`);
    } catch (error) {
      caught = error;
    }
    assert.ok(isUniqueViolationError(caught), "issuer が raced に数える例外の形");
  });

  test("頁の上限より行が多くても、1 回の実行で窓の全行に出す（古い行で止まって新しい行が残らない）", async () => {
    useTestKey();
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const { db, sql } = await seed();
    const out = await issuePurchaseReceipts(db, { limit: 1 });
    assert.equal(out.issued, 2);
    assert.ok(out.pages >= 2, `pages ${out.pages}`);
    const n = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(DISTINCT purchase_id)::int AS n FROM purchase_receipts`));
    assert.equal(n[0].n, 2);
  });

  test("署名鍵が無ければ発行しない", async () => {
    delete process.env.VET402_RESPONSE_SIGNING_KEY;
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const { db } = await seed();
    const out = await issuePurchaseReceipts(db);
    assert.equal(out.status, "no_signing_key");
    assert.equal(out.issued, 0);
  });

  test("日次 root: その日に出した受領証の行が入り、jsonl と同じ集合で、外部依存なしのスクリプトがオフラインで通る", async () => {
    useTestKey();
    const { resetResponseSigningCacheForTests, getResponseSigningJwks } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts, listPurchaseReceiptsIssuedOnDay } = await import("@/lib/receipts/purchase-receipt-store");
    const { anchorDay, readDayVerificationInputs, canonicalDayPayload } = await import("@/lib/observatory/anchors");
    const { GET: jsonlGET } = await import("@/app/data/receipts/[file]/route");
    const { db } = await seed();
    await issuePurchaseReceipts(db);
    const day = new Date().toISOString().slice(0, 10);

    const before = await canonicalDayPayload(db, day);
    const inputs = await readDayVerificationInputs(db, day);
    const receipts = await listPurchaseReceiptsIssuedOnDay(db, day);
    assert.ok(Array.isArray(receipts) && receipts.length === 2);
    const lines = inputs.currentPayload.split("\n").filter((l) => l.startsWith("purchase-receipt:v1:"));
    assert.deepEqual(lines, receipts.map((r) => r.anchor.line), "root の行 = その日の受領証（同じ並び）");
    assert.ok(inputs.currentPayload.startsWith(before.payload));

    const anchored = await anchorDay(day);
    assert.equal(anchored.status, "created");

    const res = await jsonlGET(new NextRequest(`http://localhost/data/receipts/${day}.jsonl`), {
      params: Promise.resolve({ file: `${day}.jsonl` }),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    const jsonl = text.trim().split("\n").map((l) => JSON.parse(l) as { receipt_sha256: string; checks: string[] });
    assert.deepEqual(jsonl.map((l) => l.receipt_sha256), receipts.map((r) => r.receipt_sha256));
    assert.equal(jsonl[0].checks.length, 3);

    const dir = mkdtempSync(join(tmpdir(), "vt-receipt-"));
    writeFileSync(join(dir, "receipt.json"), JSON.stringify(jsonl[0]));
    writeFileSync(join(dir, "keys.json"), JSON.stringify(getResponseSigningJwks()));
    writeFileSync(join(dir, "day.txt"), inputs.currentPayload);
    const out = execFileSync(
      process.execPath,
      [
        join(process.cwd(), "scripts/verify-receipt.ts"),
        "--receipt", join(dir, "receipt.json"),
        "--jwks", join(dir, "keys.json"),
        "--day-payload", join(dir, "day.txt"),
        "--prev-root", "genesis",
        "--root", anchored.rootHash,
      ],
      { encoding: "utf8" },
    );
    assert.equal(out.trim().split("\n").filter((l) => l.startsWith("PASS")).length, 5, out);

    // 1 文字変えた受領証はスクリプトが落とす。
    const tampered = JSON.parse(JSON.stringify(jsonl[0])) as { receipt: { amount_paid: string } };
    tampered.receipt.amount_paid = "999999";
    writeFileSync(join(dir, "bad.json"), JSON.stringify(tampered));
    let failed = false;
    try {
      execFileSync(process.execPath, [join(process.cwd(), "scripts/verify-receipt.ts"), "--receipt", join(dir, "bad.json"), "--jwks", join(dir, "keys.json")], { encoding: "utf8" });
    } catch {
      failed = true;
    }
    assert.ok(failed, "書き換えた受領証は exit 1");
  });

  test("表が無い DB: 発行は missing_table、日次 root のバイト列は受領証を出す前と同じ", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    useTestKey();
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const { anchorPayloadForDay, canonicalDayPayload } = await import("@/lib/observatory/anchors");
    const { anchorPayloadForDay: monthly } = await import("@/lib/observatory/monthly-freeze");
    await seed();
    await db.execute(sql`ALTER TABLE purchase_receipts RENAME TO purchase_receipts_hidden`);
    try {
      const out = await issuePurchaseReceipts(db);
      assert.equal(out.status, "missing_table");
      const day = "2026-12-01";
      const { payload } = await canonicalDayPayload(db, day);
      assert.equal(await anchorPayloadForDay(db, day, payload), await monthly(db, day, payload));
    } finally {
      await db.execute(sql`ALTER TABLE purchase_receipts_hidden RENAME TO purchase_receipts`);
    }
  });
}
