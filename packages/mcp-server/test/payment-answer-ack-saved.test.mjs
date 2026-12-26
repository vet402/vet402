import test from "node:test";
import assert from "node:assert/strict";
import {
  installPaymentAckOnStdioTransport,
  planPaymentAckAfterTool,
  registerPaymentAck,
} from "../dist/payment-answer-ack.js";
test("planPaymentAckAfterTool on abort records answerSavedPath when savedPath is set", async () => {
  const nonce = `0x${"e".repeat(64)}`;
  let row = {
    idempotencyKey: "k",
    resource: "https://x.example/p",
    network: "eip155:8453",
    chainId: 8453,
    payer: `0x${"b".repeat(40)}`,
    payTo: `0x${"c".repeat(40)}`,
    asset: `0x${"d".repeat(40)}`,
    amount: "1",
    nonce,
    validAfter: "0",
    validBefore: "9999999999",
    recordedAt: new Date().toISOString(),
    state: "paid",
    txHash: null,
    delivered: true,
    answerPending: true,
  };
  const journal = {
    list: async () => [{ nonce, answerPending: true, idempotencyKey: "k" }],
    get: async () => row,
    put: async (_k, r) => {
      row = r;
    },
  };
  const ac = new AbortController();
  ac.abort();
  await planPaymentAckAfterTool(
    { signal: ac.signal, requestId: "aborted-save" },
    { nonce, paid: true, savedPath: "/tmp/answer.txt", paymentJournal: journal },
  );
  assert.equal(row.answerSavedPath, "/tmp/answer.txt");
});

test("installPaymentAckOnStdioTransport keeps answerPending when send rejects", async () => {
  const nonce = `0x${"a".repeat(64)}`;
  let row = {
    idempotencyKey: "k",
    resource: "https://x.example",
    network: "eip155:8453",
    chainId: 8453,
    payer: `0x${"b".repeat(40)}`,
    payTo: `0x${"c".repeat(40)}`,
    asset: `0x${"d".repeat(40)}`,
    amount: "1",
    nonce,
    validAfter: "0",
    validBefore: "9999999999",
    recordedAt: new Date().toISOString(),
    state: "paid",
    txHash: null,
    delivered: true,
    answerPending: true,
  };
  const journal = {
    list: async () => [{ nonce, answerPending: true, idempotencyKey: "k" }],
    get: async () => row,
    put: async (_k, r) => {
      row = r;
    },
  };
  registerPaymentAck("req-1", { nonce, paymentJournal: journal });
  const transport = {
    send: async () => {
      throw new Error("write failed");
    },
  };
  installPaymentAckOnStdioTransport(transport);
  await assert.rejects(() => transport.send({ jsonrpc: "2.0", id: "req-1", result: {} }));
  assert.equal(row.answerPending, true);
});