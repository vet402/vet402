import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as verifyPOST } from "@/app/api/v1/receipts/verify/route";
import {
  sellerRecordReceiptMessage,
  signSellerRecordReceipt,
  verifySellerRecordReceipt,
} from "@/lib/receipts/verdict-receipt";

const SIGNER_ENV = "VET402_RECEIPT_SIGNER_KEY";
const TEST_SIGNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const saved = process.env[SIGNER_ENV];

beforeEach(() => {
  process.env[SIGNER_ENV] = TEST_SIGNER_KEY;
});
afterEach(() => {
  if (saved === undefined) delete process.env[SIGNER_ENV];
  else process.env[SIGNER_ENV] = saved;
});

test("seller record receipt signs and verifies", async () => {
  const record_sha256 = "a".repeat(64);
  const host = "shop.example";
  const as_of = "2026-11-30T00:00:00.000Z";
  const receipt = await signSellerRecordReceipt({ recordSha256: record_sha256, host, asOf: as_of });
  assert.ok(receipt);
  assert.equal(receipt!.kind, "seller_record");
  const ok = await verifySellerRecordReceipt({ ...receipt! });
  assert.deepEqual(ok, { ok: true });

  const bad = await verifySellerRecordReceipt({ ...receipt!, record_sha256: "b".repeat(64) });
  assert.deepEqual(bad, { ok: false, error: "invalid_signature" });
});

test("POST /api/v1/receipts/verify accepts kind seller_record", async () => {
  const record_sha256 = "c".repeat(64);
  const receipt = await signSellerRecordReceipt({
    recordSha256: record_sha256,
    host: "b.example",
    asOf: "2026-11-30T00:00:00.000Z",
  });
  assert.ok(receipt);
  const res = await verifyPOST(
    new NextRequest("http://localhost/api/v1/receipts/verify", {
      method: "POST",
      body: JSON.stringify({ ...receipt, kind: "seller_record" }),
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.1" },
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("seller record receipt message shape", () => {
  const msg = sellerRecordReceiptMessage({
    record_sha256: "d".repeat(64),
    host: "shop.example",
    as_of: "2026-11-30T00:00:00.000Z",
  });
  assert.match(msg, /^vet402\.com seller record receipt/);
  assert.ok(msg.includes("record sha256:"));
  assert.ok(msg.includes("host: shop.example"));
  assert.ok(msg.includes("It moves no funds."));
});