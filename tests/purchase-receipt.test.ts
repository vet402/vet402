// purchase_receipt.v1 の形・指紋・署名（2026-11-30 A-L4）。DB なし。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import {
  PURCHASE_RECEIPT_PREFIX,
  appendPurchaseReceiptLines,
  buildPurchaseReceiptBody,
  purchaseReceiptSha256,
  purchaseReceiptSignedText,
  receiptStateSha256,
  termsHashOf,
  verifyPurchaseReceipt,
  type PurchaseReceiptState,
} from "@/lib/receipts/purchase-receipt";
import { receiptStateOfRow, type ReceiptSourceRow } from "@/lib/receipts/purchase-receipt-store";
import {
  buildSignatureBytes,
  getResponseSigningJwks,
  resetResponseSigningCacheForTests,
  signBytesWithResponseKey,
  verifyResponseSignature,
} from "@/lib/signing/response-signature";

function useKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

const ROW: ReceiptSourceRow = {
  purchase_id: "0b8c2a52-6f5e-4c1a-9d2e-1f0a3b4c5d6e",
  resource_key: "seller.example/api/quote",
  method: "GET",
  network: "eip155:8453",
  asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  scheme: "exact",
  amount_units: "1000",
  amount_paid: "1000",
  pay_to: `0x${"c".repeat(40)}`,
  response_sha256: "b".repeat(64),
  response_bytes: "42",
  response_fingerprint: null,
  content_type_match: true,
  http_status_paid: 200,
  status: "settled",
  payload_non_empty: true,
  attempted_at: "2026-12-01T12:00:00.000000Z",
  payer: `0x${"a".repeat(40)}`,
  tx_hash: `0x${"1".repeat(64)}`,
};

function signedOf(state: PurchaseReceiptState) {
  const receipt = buildPurchaseReceiptBody(state, {
    issuedAt: "2026-12-02T01:00:00.000Z",
    supersedes: null,
    rulesVersion: "2026-11-13.1",
  });
  const s = signBytesWithResponseKey(Buffer.from(purchaseReceiptSignedText(receipt), "utf8"))!;
  return {
    type: "purchase_receipt.v1",
    receipt,
    receipt_sha256: purchaseReceiptSha256(receipt),
    signature: { alg: "ed25519", kid: s.kid, value: s.sig },
  };
}

test("行から状態: 本文を読み切れなかった行は response_bytes を出さず、basis で言う", () => {
  const truncated = receiptStateOfRow({ ...ROW, response_sha256: null, response_bytes: null, response_fingerprint: "truncated" });
  assert.equal(truncated.response_basis, "truncated");
  assert.equal(truncated.response_bytes, null);
  const notRead = receiptStateOfRow({ ...ROW, status: "settle_failed", amount_paid: "0", response_sha256: null, response_bytes: null });
  assert.equal(notRead.response_basis, "not_read");
  assert.equal(notRead.delivery, null, "settled でない行は delivery を持たない（delivery.csv と同じ）");
  assert.equal(receiptStateOfRow(ROW).delivery, "delivered");
});

test("terms_hash は受領証の項目だけから決まり、どの約束の項目を変えても変わる", () => {
  const state = receiptStateOfRow(ROW);
  const base = termsHashOf(state);
  assert.match(base, /^x402-terms\.v1:[0-9a-f]{64}$/);
  for (const k of ["resource_key", "method", "network", "asset", "scheme", "amount_quoted", "pay_to"] as const) {
    assert.notEqual(termsHashOf({ ...state, [k]: "changed" }), base, k);
  }
  // 約束でない項目（結果）は約束の指紋を変えない。
  const outcomeChanged: PurchaseReceiptState = { ...state, outcome: "settle_failed", amount_paid: "0" };
  assert.equal(termsHashOf(outcomeChanged), base);
});

test("状態の指紋は発行時刻・前の受領証・規則の版で変わらない", () => {
  const state = receiptStateOfRow(ROW);
  const a = buildPurchaseReceiptBody(state, { issuedAt: "2026-12-02T01:00:00.000Z", supersedes: null, rulesVersion: "a" });
  const b = buildPurchaseReceiptBody(state, { issuedAt: "2026-12-03T01:00:00.000Z", supersedes: "f".repeat(64), rulesVersion: "b" });
  assert.notEqual(purchaseReceiptSha256(a), purchaseReceiptSha256(b));
  assert.equal(receiptStateSha256(state), receiptStateSha256(receiptStateOfRow({ ...ROW })));
  assert.notEqual(receiptStateSha256(state), receiptStateSha256(receiptStateOfRow({ ...ROW, tx_hash: `0x${"2".repeat(64)}` })));
});

test("署名: 通る・1 項目でも変えると落ちる・知らない kid は落ちる", () => {
  useKey();
  const jwks = getResponseSigningJwks();
  const good = signedOf(receiptStateOfRow(ROW));
  assert.deepEqual(verifyPurchaseReceipt(good, jwks), { ok: true, kid: good.signature.kid });

  const changed = JSON.parse(JSON.stringify(good));
  changed.receipt.http_status = 500;
  assert.deepEqual(verifyPurchaseReceipt({ ...changed, receipt_sha256: undefined }, jwks), { ok: false, error: "invalid_signature" });
  assert.deepEqual(verifyPurchaseReceipt(changed, jwks), { ok: false, error: "receipt_sha256_mismatch" });

  const terms = JSON.parse(JSON.stringify(good));
  terms.receipt.pay_to = `0x${"d".repeat(40)}`;
  assert.deepEqual(verifyPurchaseReceipt({ ...terms, receipt_sha256: undefined }, jwks), { ok: false, error: "terms_hash_mismatch" });

  assert.deepEqual(verifyPurchaseReceipt(good, { keys: [] }), { ok: false, error: "unknown_kid" });
  assert.deepEqual(verifyPurchaseReceipt({ receipt: "x" }, jwks), { ok: false, error: "invalid_input" });
});

test("応答署名と取り違えない: 受領証の署名は応答署名として通らず、逆も通らない", () => {
  useKey();
  const jwks = getResponseSigningJwks();
  const good = signedOf(receiptStateOfRow(ROW));
  assert.ok(purchaseReceiptSignedText(good.receipt).startsWith(PURCHASE_RECEIPT_PREFIX));
  const header = `v=1; alg=ed25519; keyid=${good.signature.kid}; signed_at=2026-12-02T01:00:00Z; sig=${good.signature.value}`;
  assert.equal(verifyResponseSignature(header, "/api/v1/receipts", good.receipt, jwks), false);

  // 応答署名のバイト列（JCS の "{" で始まる）に付けた署名は、受領証として通らない。
  const der = Buffer.from(process.env.VET402_RESPONSE_SIGNING_KEY!, "base64");
  const pk = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const responseSig = sign(null, buildSignatureBytes("/x", "2026-12-02T01:00:00Z", good.receipt), pk).toString("base64url");
  const forged = { ...good, receipt_sha256: undefined, signature: { ...good.signature, value: responseSig } };
  assert.deepEqual(verifyPurchaseReceipt(forged, jwks), { ok: false, error: "invalid_signature" });
});

test("日次ペイロード: 受領証が無ければ 1 バイトも変えない・あれば昇順で末尾に足す", () => {
  assert.equal(appendPurchaseReceiptLines("P", []), "P");
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  assert.equal(appendPurchaseReceiptLines("P", [b, a]), `P\npurchase-receipt:v1:${a}\npurchase-receipt:v1:${b}`);
  assert.throws(() => appendPurchaseReceiptLines("P", ["not-a-hash"]));
});

test("MCP get_purchase_receipts: url か purchase_id のどちらか 1 つ・5 件まで・表が無ければ receipts_enabled false", async () => {
  const { registerVet402Tools } = await import("@/lib/mcp/tools");
  type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>;
  const handlers = new Map<string, Handler>();
  const fakeServer = { registerTool: (name: string, _meta: unknown, h: Handler) => handlers.set(name, h) };
  useKey();
  const one = signedOf(receiptStateOfRow(ROW));
  const published = { ...one, type: "purchase_receipt.v1" as const, signature: { ...one.signature, alg: "ed25519" as const }, anchor: { day: "2026-12-02", line: `purchase-receipt:v1:${one.receipt_sha256}`, day_payload_url: "u", anchors_url: "a" } };
  let answer: unknown = Array.from({ length: 7 }, () => published);
  const seen: unknown[] = [];
  registerVet402Tools(
    fakeServer as never,
    { purchaseReceipts: async (t: unknown) => (seen.push(t), answer as never) } as never,
    { unavailable: false },
  );
  const h = handlers.get("get_purchase_receipts")!;
  assert.equal((await h({})).isError, true);
  assert.equal((await h({ url: "https://seller.example/api/quote", purchase_id: ROW.purchase_id })).isError, true);
  assert.equal((await h({ url: "http://seller.example/api/quote" })).isError, true);
  const byUrl = await h({ url: "https://seller.example/api/quote" });
  assert.equal(byUrl.structuredContent?.count, 5);
  assert.equal(byUrl.structuredContent?.truncated, true);
  assert.deepEqual(seen[0], { url: "https://seller.example/api/quote", limit: 5 });
  answer = "missing_table";
  const off = await h({ purchase_id: ROW.purchase_id });
  assert.equal(off.structuredContent?.receipts_enabled, false);
  answer = "invalid";
  assert.equal((await h({ purchase_id: "x" })).isError, true);
});
