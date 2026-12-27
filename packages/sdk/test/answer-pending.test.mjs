// answerPending + acknowledgePayment (sdk-s2, design items 9–10).
import "./_fresh-guard.mjs";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import test from "node:test";
import assert from "node:assert/strict";
import { safePay, createMemoryPaymentJournal, acknowledgePayment } from "../dist/index.js";
import { keccak256Bytes } from "../dist/keccak256.js";
import { world, payToOf, USDC } from "./_safe-pay-harness.mjs";
import {
  AUTHORIZATION_USED_TOPIC,
  AUTHORIZATION_STATE_SELECTOR,
} from "../dist/safe-pay-journal.js";
import { createHash } from "node:crypto";

const A = "https://a.example/v1/q";
const H = "f".repeat(64);
const RPC = "https://rpc.example/base";
const PAYER = "0xDB62BD202914609830fA656F87996b91be3Aa673";
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const txOf = (url) => `0x${createHash("sha256").update(url).digest("hex")}`;
const hex = (n) => `0x${n.toString(16)}`;
const pad = (h) => h.toLowerCase().replace(/^0x/, "").padStart(64, "0");

function chainWorld(sellers, { settleOnPaid = true } = {}) {
  const w = world(sellers);
  const chain = { time: Math.floor(Date.now() / 1000), head: 100, used: new Set(), receipts: {}, calls: [], broken: false };
  const puts = [];
  const journal = createMemoryPaymentJournal();
  const spy = {
    get: (k) => journal.get(k),
    put: (k, r) => {
      puts.push({ ...r });
      return journal.put(k, r);
    },
    list: () => journal.list(),
  };
  let signedNonce = null;
  const baseSigner = w.signer;
  w.signer = {
    address: baseSigner.address,
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") signedNonce = t.message.nonce;
      return baseSigner.signTypedData(t);
    },
  };
  const lastNonce = () => signedNonce;
  const settle = (nonce, tx, block = chain.head) => {
    chain.used.add(nonce.toLowerCase());
    chain.receipts[tx] = {
      status: "0x1",
      blockNumber: hex(block),
      logs: [{ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, `0x${pad(PAYER)}`, nonce.toLowerCase()] }],
    };
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RPC) {
      const { method, params } = JSON.parse(init.body);
      chain.calls.push(method);
      if (chain.broken) return new Response("bad gateway", { status: 502 });
      if (method === "eth_getTransactionReceipt") {
        const tx = params[0];
        const r = chain.receipts[tx];
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: r ?? null }), { status: 200 });
      }
      if (method === "eth_getBlockByNumber") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { timestamp: hex(chain.time), number: hex(chain.head) } }), { status: 200 });
      }
      if (method === "eth_call") {
        const data = params[0].data;
        const nonce = `0x${data.slice(-64)}`;
        const used = chain.used.has(nonce.toLowerCase());
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: used ? "0x" + "1".repeat(64) : "0x" + "0".repeat(64) }), { status: 200 });
      }
      if (method === "eth_blockNumber") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: hex(chain.head) }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }
    const paid = await w.fetchImpl(input, init);
    if (settleOnPaid && url.includes("a.example") && init.headers) {
      const h = new Headers(init.headers);
      if (h.get("PAYMENT-SIGNATURE") || h.get("payment-signature")) {
        const n = lastNonce();
        if (n) settle(n, txOf(A));
      }
    }
    return paid;
  };
  return { ...w, fetchImpl, chain, journal: spy, puts, settle, lastNonce };
}

const baseOpts = (w, over = {}) => ({
  account: w.signer,
  fetch: w.fetchImpl,
  paymentJournal: w.journal,
  rpcUrl: RPC,
  chainCheckMs: 0,
  ...over,
});

test("holdUntilAcknowledged sets answerPending until acknowledgePayment", async () => {
  resetPaymentGuardForTests();
  const w = chainWorld({ [A]: allow(0) });
  const o = baseOpts(w, { holdUntilAcknowledged: true });
  const first = await safePay(A, undefined, o);
  assert.equal(first.status, "paid");
  const rows = await w.journal.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].answerPending, true);
  const second = await safePay(A, undefined, o);
  assert.equal(second.status, "already_paid");
  assert.ok(second.reasonCodes.some((c) => String(c).includes("answer_not_delivered")));
  assert.equal(w.seen.eip3009.length, 1);
  const cleared = await acknowledgePayment({ nonce: rows[0].nonce, paymentJournal: w.journal });
  assert.equal(cleared, true);
  const after = await w.journal.get(rows[0].idempotencyKey);
  assert.equal(after.answerPending, false);
  const third = await safePay(A, undefined, o);
  assert.equal(third.status, "paid");
  assert.equal(w.seen.eip3009.length, 2);
});

test("without holdUntilAcknowledged the journal omits a blocking answerPending flag", async () => {
  resetPaymentGuardForTests();
  const w = chainWorld({ [A]: allow(0) });
  await safePay(A, undefined, baseOpts(w));
  const rows = await w.journal.list();
  assert.equal(rows[0].answerPending, false);
});

test("acknowledgePayment on memory journal returns false when nonce does not match", async () => {
  const journal = createMemoryPaymentJournal();
  await journal.put("k", {
    idempotencyKey: "k",
    resource: A,
    network: "eip155:8453",
    chainId: 8453,
    payer: PAYER,
    payTo: payToOf(0),
    asset: USDC,
    amount: "10000",
    nonce: "0x" + "1".repeat(64),
    validAfter: "0",
    validBefore: "9999999999",
    recordedAt: new Date().toISOString(),
    state: "paid",
    txHash: null,
    delivered: true,
    answerPending: true,
  });
  assert.equal(await acknowledgePayment({ nonce: "0x" + "2".repeat(64), paymentJournal: journal }), false);
});