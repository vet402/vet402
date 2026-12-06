// SAFE_PAY B4 (2026-12-06): POST /api/v1/safepay/reports counts a buyer's safePay receipt only when the EIP-712
// signature checks, the payer is not vet402's, and the transaction is found on chain moving the receipt's amount
// from the payer to payTo, once per transaction. Without the table it answers 503 not_accepting_yet first.
// No network, no money: the signer is a generated test key and the chain read is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyTypedData } from "viem";
import { processSafePayReport, type ChainRead, type SafePayReportDeps } from "@/lib/safepay-reports/intake";
import {
  SAFE_PAY_RECEIPT_DOMAIN,
  SAFE_PAY_RECEIPT_PRIMARY_TYPE,
  SAFE_PAY_RECEIPT_TYPES,
  type SafePayReceiptIn,
} from "@/lib/safepay-reports/receipt-shape";
import * as sdkReceipt from "../packages/sdk/src/safe-pay-receipt";
import { deliveryProofReportsText } from "@/lib/safepay-reports/read";

const PAY_TO = "0x00000000000000000000000000000000000000aa";
const ZERO = `0x${"0".repeat(64)}`;
const TX = `0x${"ab".repeat(32)}`;

async function signedReceipt(over: Partial<SafePayReceiptIn["message"]> = {}, key = generatePrivateKey()) {
  const acct = privateKeyToAccount(key);
  const message = {
    resource: "https://seller.example/v1/q",
    method: "GET",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: PAY_TO,
    amount: "10000",
    payer: acct.address,
    txHash: TX,
    challengeSha256: ZERO,
    responseStatus: 200,
    bodySha256: ZERO,
    verdict: "ALLOW",
    delivered: true,
    issuedAt: 1_765_000_000,
    ...over,
  };
  // The SDK signs exactly this (signSafePayReceipt).
  const signature = await acct.signTypedData({
    domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
    types: SAFE_PAY_RECEIPT_TYPES,
    primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
    message: { ...message, payer: message.payer as `0x${string}`, challengeSha256: message.challengeSha256 as `0x${string}`, bodySha256: message.bodySha256 as `0x${string}`, responseStatus: BigInt(message.responseStatus), issuedAt: BigInt(message.issuedAt) },
  });
  return { receipt: { version: 1, domain: SAFE_PAY_RECEIPT_DOMAIN, primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE, message, signature, unsigned_reason: null, evidence: { paymentRequired: null } }, acct };
}

const eoaSignatureValid: SafePayReportDeps["eoaSignatureValid"] = async (r) => {
  try {
    return await verifyTypedData({
      address: r.message.payer as `0x${string}`,
      domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
      types: SAFE_PAY_RECEIPT_TYPES,
      primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
      message: { ...r.message, payer: r.message.payer as `0x${string}`, challengeSha256: r.message.challengeSha256 as `0x${string}`, bodySha256: r.message.bodySha256 as `0x${string}`, responseStatus: BigInt(r.message.responseStatus), issuedAt: BigInt(r.message.issuedAt) },
      signature: r.signature as `0x${string}`,
    });
  } catch {
    return false;
  }
};

/** A fake db: the table check either throws undefined_table or passes, and inserts keep one row per tx. */
function fakeDb(tableExists = true) {
  const keys = new Set<string>();
  const inserted: unknown[][] = [];
  const db = {
    execute: async (q: unknown) => {
      const chunks = (q as { queryChunks: unknown[] }).queryChunks;
      const text = chunks.map((c) => (typeof c === "object" && c && "value" in c ? (c as { value: string[] }).value.join("") : "")).join("?");
      if (text.includes("FROM safepay_reports LIMIT 0")) {
        if (!tableExists) throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
        return [];
      }
      if (text.includes("INSERT INTO safepay_reports")) {
        const params = chunks.filter((c) => !(typeof c === "object" && c && "value" in c));
        const key = `${params[0]}|${params[1]}`;
        if (keys.has(key)) return [];
        keys.add(key);
        inserted.push(params);
        return [{ id: keys.size }];
      }
      throw new Error(`unexpected query: ${text}`);
    },
  };
  return { db, inserted };
}

function deps(over: Partial<SafePayReportDeps> & { chain?: ChainRead; own?: boolean; tableExists?: boolean } = {}) {
  const { db, inserted } = fakeDb(over.tableExists ?? true);
  const chainCalls: string[] = [];
  const d: SafePayReportDeps = {
    db,
    eoaSignatureValid,
    isOwnPayer: async () => over.own ?? false,
    readChain: async (network, tx, payer) => {
      chainCalls.push(tx);
      return over.chain ?? { state: "confirmed", block: "1", from: payer, to: PAY_TO, asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", amount: "10000" };
    },
    ...over,
  };
  return { d, inserted, chainCalls };
}

test("B4-1 no table: 503 not_accepting_yet before any signature or chain read, nothing kept", async () => {
  const { receipt } = await signedReceipt();
  let recovered = 0;
  const { d, chainCalls, inserted } = deps({ tableExists: false, eoaSignatureValid: async () => { recovered += 1; return false; } });
  const out = await processSafePayReport({ receipt }, d);
  assert.equal(out.status, 503);
  assert.deepEqual(out.body, { counted: false, reason: "not_accepting_yet" });
  assert.equal(recovered, 0);
  assert.equal(chainCalls.length, 0);
  assert.equal(inserted.length, 0);
});

test("B4-2 a signed receipt with its transaction on chain is counted once, and the same tx again is not", async () => {
  const key = generatePrivateKey();
  const { receipt } = await signedReceipt({}, key);
  const { d, inserted } = deps();
  const first = await processSafePayReport({ receipt }, d);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { counted: true, reason: null, delivered: true, host: "seller.example" });
  // The same transaction, signed again later and spelled in upper case, is still one count.
  const second = await signedReceipt({ txHash: `0x${"AB".repeat(32)}`, issuedAt: 1_765_000_999 }, key);
  const again = await processSafePayReport({ receipt: second.receipt }, d);
  assert.equal(again.body.counted, false);
  assert.equal(again.body.reason, "duplicate_tx");
  assert.equal(inserted.length, 1);
  // What is stored: no payer, no body.
  assert.ok(!inserted[0].includes(receipt.message.payer));
});

test("B4-3 refusals: unsigned, a tampered message, vet402's wallet, no tx, unconfirmed, wrong amount or payee", async () => {
  const { receipt } = await signedReceipt();
  const cases: [string, unknown, Partial<Parameters<typeof deps>[0]>, string, number][] = [
    ["unsigned", { ...receipt, signature: null }, {}, "unsigned", 422],
    ["tampered", { ...receipt, message: { ...receipt.message, amount: "99999" } }, {}, "signature_invalid", 422],
    ["own wallet", receipt, { own: true }, "vet402_wallet", 422],
    ["chain unsupported", receipt, { chain: { state: "unsupported" } }, "unsupported_network", 422],
    ["chain down", receipt, { chain: { state: "unavailable" } }, "chain_unavailable", 503],
    ["not found", receipt, { chain: { state: "not_found", block: null, from: null, to: null, asset: null, amount: null } }, "tx_not_confirmed", 422],
    ["wrong amount", receipt, { chain: { state: "confirmed", block: "1", from: receipt.message.payer, to: PAY_TO, asset: null, amount: "1" } }, "chain_mismatch", 422],
    ["wrong payee", receipt, { chain: { state: "confirmed", block: "1", from: receipt.message.payer, to: "0x00000000000000000000000000000000000000bb", asset: null, amount: "10000" } }, "chain_mismatch", 422],
    ["wrong payer on chain", receipt, { chain: { state: "confirmed", block: "1", from: "0x00000000000000000000000000000000000000cc", to: PAY_TO, asset: null, amount: "10000" } }, "chain_mismatch", 422],
  ];
  for (const [name, r, over, reason, status] of cases) {
    const { d, inserted } = deps(over);
    const out = await processSafePayReport({ receipt: r }, d);
    assert.equal(out.body.reason, reason, name);
    assert.equal(out.status, status, name);
    assert.equal(out.body.counted, false, name);
    assert.equal(inserted.length, 0, name);
  }
  const noTx = await signedReceipt({ txHash: "" });
  const { d } = deps();
  assert.equal((await processSafePayReport({ receipt: noTx.receipt }, d)).body.reason, "no_transaction");
});

test("B4-4 malformed input is 400 invalid_receipt", async () => {
  const { d } = deps();
  for (const bad of [null, [], {}, { receipt: { domain: { name: "other", version: "1" } } }]) {
    const out = await processSafePayReport(bad, d);
    assert.equal(out.status, 400);
    assert.equal(out.body.reason, "invalid_receipt");
  }
  const { receipt } = await signedReceipt({ resource: "http://seller.example/v1/q" });
  assert.equal((await processSafePayReport({ receipt }, d)).body.reason, "invalid_receipt");
});

test("B4-5 the server copy of the receipt domain and types equals the SDK's", () => {
  assert.deepEqual(SAFE_PAY_RECEIPT_DOMAIN, sdkReceipt.SAFE_PAY_RECEIPT_DOMAIN);
  assert.equal(SAFE_PAY_RECEIPT_PRIMARY_TYPE, sdkReceipt.SAFE_PAY_RECEIPT_PRIMARY_TYPE);
  assert.deepEqual(SAFE_PAY_RECEIPT_TYPES, sdkReceipt.SAFE_PAY_RECEIPT_TYPES);
});

test("B4-6 the seller-page reader imports no payment, chain or viem code", () => {
  const src = readFileSync("src/lib/safepay-reports/read.ts", "utf8");
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["@/lib/db/pg-errors", "@/lib/settlements/upsert", "drizzle-orm"].sort());
});

test("B4-7 the migration exists, has the one-per-tx index, and is not run by code", () => {
  const sqlText = readFileSync("scripts/sql/2026-12-06-safepay-reports.sql", "utf8");
  assert.match(sqlText, /CREATE UNIQUE INDEX IF NOT EXISTS safepay_reports_tx_uq ON safepay_reports \(network, tx_hash\)/);
  assert.doesNotMatch(sqlText, /\bpayer\b\s+text/, "the table must not keep the payer");
  const route = readFileSync("src/app/api/v1/safepay/reports/route.ts", "utf8");
  assert.doesNotMatch(route, /2026-12-06-safepay-reports\.sql"?\)/, "the route must not apply the migration");
  assert.doesNotMatch(route, /CREATE TABLE/);
});

test("C4 the delivery proof sentence says counts only, and says when reports are not open", () => {
  assert.equal(deliveryProofReportsText("not_open"), "Buyer reports from safePay are not open yet.");
  assert.equal(deliveryProofReportsText(null), "Buyer reports from safePay are not open yet.");
  assert.match(deliveryProofReportsText({ delivered: 0, notDelivered: 0 }), /No buyer has reported/);
  const s = deliveryProofReportsText({ delivered: 3, notDelivered: 1 });
  assert.match(s, /reported 3 delivered and 1 not delivered/);
  for (const t of [s, deliveryProofReportsText("not_open")]) {
    assert.doesNotMatch(t, /\bwe\b|\bour\b|—|;|\b(every|never|always|only|daily)\b/i);
  }
});
