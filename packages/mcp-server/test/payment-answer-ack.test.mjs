import test from "node:test";
import assert from "node:assert/strict";
import {
  registerPaymentAck,
  dropPaymentAck,
  installPaymentAckOnStdioTransport,
  planPaymentAckAfterTool,
} from "../dist/payment-answer-ack.js";
import { createMemoryPaymentJournal } from "../../sdk/dist/index.js";

test("installPaymentAckOnStdioTransport clears answerPending after send resolves", async () => {
  const pending = new Map();
  const journal = {
    list: async () => [{ nonce: "0x" + "a".repeat(64), answerPending: true, idempotencyKey: "k" }],
    get: async () => ({
      idempotencyKey: "k",
      resource: "https://x.example",
      network: "eip155:8453",
      chainId: 8453,
      payer: "0x" + "b".repeat(40),
      payTo: "0x" + "c".repeat(40),
      asset: "0x" + "d".repeat(40),
      amount: "1",
      nonce: "0x" + "a".repeat(64),
      validAfter: "0",
      validBefore: "9999999999",
      recordedAt: new Date().toISOString(),
      state: "paid",
      txHash: null,
      delivered: true,
      answerPending: true,
    }),
    put: async (_k, r) => {
      pending.set("row", r);
    },
  };
  registerPaymentAck("req-1", { nonce: "0x" + "a".repeat(64), paymentJournal: journal });
  const transport = {
    send: async (msg) => msg,
  };
  installPaymentAckOnStdioTransport(transport);
  await transport.send({ jsonrpc: "2.0", id: "req-1", result: {} });
  assert.equal(pending.get("row")?.answerPending, false);
  dropPaymentAck("req-1");
});

test("planPaymentAckAfterTool leaves answerPending set when the caller aborted", async () => {
  const journal = createMemoryPaymentJournal();
  const nonce = `0x${"f".repeat(64)}`;
  await journal.put("k", {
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
  });
  await planPaymentAckAfterTool(
    { signal: { aborted: true }, requestId: "aborted-1" },
    { nonce, paid: true, paymentJournal: journal },
  );
  const row = await journal.get("k");
  assert.equal(row?.answerPending, true);
});