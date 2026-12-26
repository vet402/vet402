// safePay receipts (B2) and the delivery check (B1). Keys are generated for the test only.
import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hashTypedData } from "viem";
import {
  signSafePayReceipt,
  verifySafePayReceipt,
  sha256Hex,
  SAFE_PAY_RECEIPT_TYPES,
  SAFE_PAY_RECEIPT_DOMAIN,
  ERC1271_MAGIC_VALUE,
  judgeDelivery,
  readDeclaredOutput,
  contentTypeMatches,
  safePay,
} from "../dist/index.js";
import { world, payToOf, b64 } from "./_safe-pay-harness.mjs";

const PR = b64({ x402Version: 2, resource: { url: "https://a.example/q", mimeType: "application/json" }, accepts: [] });

async function message(payer) {
  return {
    resource: "https://a.example/q",
    method: "GET",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: payToOf(1),
    amount: "10000",
    payer,
    txHash: `0x${"cd".repeat(32)}`,
    challengeSha256: await sha256Hex(PR),
    responseStatus: 200,
    bodySha256: await sha256Hex('{"answer":42}'),
    verdict: "ALLOW",
    delivered: true,
    issuedAt: 1_765_000_000,
  };
}

test("R1 a receipt signed by a generated key verifies", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const r = await signSafePayReceipt(account, await message(account.address), PR);
  assert.equal(r.unsigned_reason, null);
  assert.match(r.signature, /^0x[0-9a-f]{130}$/);
  assert.deepEqual(r.domain, SAFE_PAY_RECEIPT_DOMAIN);
  assert.deepEqual(await verifySafePayReceipt(r), { valid: true, method: "ecdsa", reason: "ok" });
});

test("R2 changing one character anywhere signed makes verification fail", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const r = await signSafePayReceipt(account, await message(account.address), PR);
  const flip = (s) => s.slice(0, -1) + (s.at(-1) === "0" ? "1" : "0");
  for (const field of ["resource", "amount", "txHash", "bodySha256", "verdict", "payTo"]) {
    const bad = structuredClone(r);
    bad.message[field] = flip(bad.message[field]);
    const v = await verifySafePayReceipt(bad);
    assert.equal(v.valid, false, field);
  }
  const badStatus = structuredClone(r);
  badStatus.message.responseStatus = 201;
  assert.equal((await verifySafePayReceipt(badStatus)).valid, false);
  const badDelivered = structuredClone(r);
  badDelivered.message.delivered = false;
  assert.equal((await verifySafePayReceipt(badDelivered)).valid, false);
  const badSig = structuredClone(r);
  badSig.signature = flip(badSig.signature.slice(0, 20)) + badSig.signature.slice(20);
  assert.equal((await verifySafePayReceipt(badSig)).valid, false);
  // The 402 kept as evidence must hash to what was signed.
  const badEvidence = structuredClone(r);
  badEvidence.evidence.paymentRequired = PR.replace(/.$/, "A");
  assert.deepEqual(await verifySafePayReceipt(badEvidence), { valid: false, method: null, reason: "challenge_hash_mismatch" });
});

test("R3 a receipt signed by another key does not verify as the payer", async () => {
  const payer = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const r = await signSafePayReceipt(other, await message(payer.address), PR);
  assert.deepEqual(await verifySafePayReceipt(r), { valid: false, method: null, reason: "signer_mismatch" });
});

test("R4 a wallet that cannot sign typed data gets an unsigned copy with the same message", async () => {
  const addr = privateKeyToAccount(generatePrivateKey()).address;
  const m = await message(addr);
  const none = await signSafePayReceipt({ address: addr }, m, PR);
  assert.deepEqual(Object.keys(none).sort(), ["domain", "evidence", "message", "primaryType", "signature", "unsigned_reason", "version"]);
  assert.equal(none.signature, null);
  assert.equal(none.unsigned_reason, "no_sign_typed_data");
  assert.deepEqual(none.message, m);
  assert.equal(none.evidence.paymentRequired, PR);
  const throws = await signSafePayReceipt({ address: addr, signTypedData: async () => { throw new Error("user rejected"); } }, m, PR);
  assert.equal(throws.unsigned_reason, "sign_failed");
  assert.equal(throws.signature, null);
  assert.deepEqual(await verifySafePayReceipt(none), { valid: false, method: null, reason: "unsigned" });
});

test("R5 ERC-1271: a smart account is valid only when the client's isValidSignature returns the magic value", async () => {
  const owner = privateKeyToAccount(generatePrivateKey());
  const smart = "0x5555555555555555555555555555555555555555";
  const r = await signSafePayReceipt(owner, await message(smart), PR);
  assert.deepEqual(await verifySafePayReceipt(r), { valid: false, method: null, reason: "signer_mismatch" });
  const calls = [];
  const client = {
    readContract: async (args) => {
      calls.push(args);
      return ERC1271_MAGIC_VALUE;
    },
  };
  assert.deepEqual(await verifySafePayReceipt(r, { client }), { valid: true, method: "erc1271", reason: "ok" });
  const expectedHash = hashTypedData({
    domain: SAFE_PAY_RECEIPT_DOMAIN, types: SAFE_PAY_RECEIPT_TYPES, primaryType: "SafePayReceipt",
    message: { ...r.message, responseStatus: BigInt(r.message.responseStatus), issuedAt: BigInt(r.message.issuedAt) },
  });
  assert.equal(calls[0].address, smart);
  assert.equal(calls[0].functionName, "isValidSignature");
  assert.deepEqual(calls[0].args, [expectedHash, r.signature]);
  const no = { readContract: async () => "0xffffffff" };
  assert.deepEqual(await verifySafePayReceipt(r, { client: no }), { valid: false, method: "erc1271", reason: "erc1271_rejected" });
});

test("R6 safePay's receipt from a real generated key verifies, and the body hash matches the answer", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const A = "https://a.example/v1/q";
  const w = world({ [A]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(0), hash: "h" } });
  const r = await safePay(A, undefined, { account, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.equal(r.receipt.message.payer, account.address);
  assert.equal(r.receipt.message.bodySha256, await sha256Hex(new Uint8Array(await r.response.arrayBuffer())));
  assert.deepEqual(await verifySafePayReceipt(r.receipt), { valid: true, method: "ecdsa", reason: "ok" });
});

test("D1 content type rules", () => {
  assert.equal(contentTypeMatches(null, null), true);
  assert.equal(contentTypeMatches("application/json", "application/json; charset=utf-8"), true);
  assert.equal(contentTypeMatches("application/json", "Application/JSON"), true);
  assert.equal(contentTypeMatches("application/json", "application/problem+json"), true);
  assert.equal(contentTypeMatches("text/*", "text/plain"), true);
  assert.equal(contentTypeMatches("*/*", "image/png"), true);
  assert.equal(contentTypeMatches("application/json", "text/html"), false);
  assert.equal(contentTypeMatches("application/json", null), false);
});

test("D2 judgeDelivery covers each reason", () => {
  const body = (s) => new TextEncoder().encode(s);
  const decl = { mimeType: "application/json", outputSchema: { type: "object", required: ["a"], properties: { a: { type: "array", items: { type: "string" } } } } };
  assert.equal(judgeDelivery(null, decl).reason, "no_response");
  assert.equal(judgeDelivery({ status: 500, contentType: "application/json", body: body("{}") }, decl).reason, "status_not_2xx");
  assert.equal(judgeDelivery({ status: 200, contentType: "application/json", body: body("") }, decl).reason, "empty_body");
  assert.equal(judgeDelivery({ status: 200, contentType: "text/html", body: body("x") }, decl).reason, "content_type_mismatch");
  assert.deepEqual(judgeDelivery({ status: 200, contentType: "application/json", body: body("nope") }, decl), { delivered: true, shapeMatches: false, reason: "body_not_json" });
  assert.deepEqual(judgeDelivery({ status: 200, contentType: "application/json", body: body('{"a":["x",1]}') }, decl), { delivered: true, shapeMatches: false, reason: "shape_mismatch:$.a[1]" });
  assert.deepEqual(judgeDelivery({ status: 200, contentType: "application/json", body: body('{"b":1}') }, decl), { delivered: true, shapeMatches: false, reason: "shape_mismatch:$.a" });
  assert.deepEqual(judgeDelivery({ status: 200, contentType: "application/json", body: body('{"a":["x"]}') }, decl), { delivered: true, shapeMatches: true, reason: "ok" });
  assert.deepEqual(judgeDelivery({ status: 200, contentType: null, body: body("x") }, { mimeType: null, outputSchema: null }), { delivered: true, shapeMatches: null, reason: "ok" });
});

test("readDeclaredOutput reads the accept of the paid network when accepts share a payTo", () => {
  const row = (network, type) => ({ scheme: "exact", network, asset: "0x1", amount: "1", payTo: "0xa", outputSchema: { output: { type } } });
  const two = { accepts: [row("eip155:8453", "object"), row("eip155:42220", "array")] };
  assert.deepEqual(readDeclaredOutput(two, "0xa", "eip155:42220").outputSchema, { type: "array" });
  assert.deepEqual(readDeclaredOutput(two, "0xa", "eip155:8453").outputSchema, { type: "object" });
  assert.equal(readDeclaredOutput(two, "0xa", "eip155:1").outputSchema, null, "none fits, so no other option's shape is used");
  const same = { accepts: [row("eip155:8453", "object"), row("eip155:42220", "object")] };
  assert.deepEqual(readDeclaredOutput(same, "0xa", "eip155:1").outputSchema, { type: "object" });
  const twoTokens = { accepts: [row("eip155:42220", "object"), { ...row("eip155:42220", "array"), asset: "0x2" }] };
  assert.equal(readDeclaredOutput(twoTokens, "0xa", "eip155:42220").outputSchema, null);
  const v1Types = { accepts: [{ ...row("eip155:8453", "object"), mimeType: "text/csv" }, { ...row("eip155:42220", "object"), mimeType: "application/json" }] };
  assert.equal(readDeclaredOutput(v1Types, "0xa", "eip155:1").mimeType, null);
  const solana = { accepts: [{ ...row("solana", "object"), payTo: "AbC" }, { ...row("solana", "array"), payTo: "Abc" }] };
  assert.deepEqual(readDeclaredOutput(solana, "Abc").outputSchema, { type: "array" });
});

test("readDeclaredOutput ignores JSON Schema envelope wrappers", () => {
  const envelope = {
    type: "object",
    properties: { type: { type: "string" }, example: { type: "object" } },
    required: ["type", "example"],
  };
  const challenge = {
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        asset: "0x1",
        amount: "1",
        payTo: "0xa",
        outputSchema: { output: envelope },
      },
    ],
  };
  assert.equal(readDeclaredOutput(challenge).outputSchema, null);
  const body = (s) => new TextEncoder().encode(s);
  const decl = readDeclaredOutput(challenge);
  assert.deepEqual(
    judgeDelivery({ status: 200, contentType: "application/json", body: body('{"type":"x"}') }, decl),
    { delivered: true, shapeMatches: null, reason: "ok" },
  );
});

test("a type and example wrapper is never the shape of the body, and a declaration without example is", () => {
  const read = (output) =>
    readDeclaredOutput({ accepts: [{ scheme: "exact", network: "eip155:8453", asset: "0x1", amount: "1", payTo: "0xa", outputSchema: { output } }] }).outputSchema;
  const str = { type: "string" };
  const wrappers = [
    { type: "object", properties: { type: { type: "object", properties: { a: str } }, example: { type: "object" } } },
    { type: "object", properties: { type: str, example: {}, format: str }, required: ["type", "format", "example"] },
    { type: "object", properties: { type: { const: "json" }, example: {} }, required: ["example"] },
  ];
  for (const w of wrappers) assert.equal(read(w), null, JSON.stringify(w));
  const real = [
    { type: "object", properties: { type: str }, required: ["type"] },
    { type: "object", properties: { type: str, format: str } },
    { type: "object", properties: { type: str, example: {}, price: str } },
    { type: "object", properties: { type: str, example: {} }, required: ["type", "price"] },
  ];
  for (const s of real) assert.deepEqual(read(s), s);
});

test("readDeclaredOutput with no payTo filters by network on every accept row", () => {
  const row = (network, type) => ({ scheme: "exact", network, asset: "0x1", payTo: "0xa", outputSchema: { output: { type } } });
  const two = { accepts: [row("eip155:8453", "object"), row("eip155:42220", "array")] };
  assert.deepEqual(readDeclaredOutput(two, null, "eip155:42220").outputSchema, { type: "array" });
  assert.equal(readDeclaredOutput(two, null, "eip155:1").outputSchema, null);
});

test("readDeclaredOutput applies the same network slug map on the receipt network", () => {
  const row = (network, mime) => ({ scheme: "exact", network, asset: "0x1", amount: "1", payTo: "0xa", mimeType: mime });
  const v1 = { accepts: [row("eip155:8453", "application/json"), row("eip155:42220", "text/csv")] };
  assert.equal(readDeclaredOutput(v1, "0xa", "base").mimeType, "application/json");
});

test("readDeclaredOutput keeps a row without amount when the network matches", () => {
  const withAmount = { scheme: "exact", network: "eip155:42220", asset: "0x2", amount: "1", payTo: "0xa", mimeType: "application/json" };
  const noAmount = { scheme: "exact", network: "eip155:42220", asset: "0x2", payTo: "0xa", mimeType: "text/csv" };
  assert.equal(readDeclaredOutput({ accepts: [noAmount, withAmount] }, "0xa", "eip155:42220").mimeType, null);
});

test("D3 readDeclaredOutput reads v2 resource.mimeType, v1 accept fields and the Bazaar schema", () => {
  assert.deepEqual(readDeclaredOutput({ resource: { mimeType: "text/csv" }, accepts: [] }), { mimeType: "text/csv", outputSchema: null });
  const v1 = { accepts: [{ payTo: "0xA", mimeType: "application/json", outputSchema: { output: { type: "object" } } }] };
  assert.deepEqual(readDeclaredOutput(v1, "0xa"), { mimeType: "application/json", outputSchema: { type: "object" } });
  const bazaar = { accepts: [{}], extensions: { bazaar: { schema: { properties: { output: { type: "array" } } } } } };
  assert.deepEqual(readDeclaredOutput(bazaar).outputSchema, { type: "array" });
  // An example value is not a schema.
  assert.equal(readDeclaredOutput({ accepts: [{ outputSchema: { output: { example: 1 } } }] }).outputSchema, null);
  assert.deepEqual(readDeclaredOutput(null), { mimeType: null, outputSchema: null });
});
