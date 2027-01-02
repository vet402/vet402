// Fake-chain tests for paymentReader (ReadPayment). No network, no money.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { ERC20_TRANSFER_TOPIC } from "../dist/pay-or-refuse.js";
import { jcsSha256Hex } from "../dist/role-decision.js";
import { forecastPayer } from "../dist/scored-buyer/pay-forecast.js";
import { forecastQuery } from "../dist/scored-buyer/query.js";
import { paymentReader } from "../dist/scored-buyer/read-payment.js";
import { createMemoryPaymentJournal, AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC } from "../dist/safe-pay-journal.js";
import { prng } from "./_safe-pay-harness.mjs";

const SHOP_URL = "https://a.example/forecast";
const AT = { station: "KSEA", local_date: "2027-02-03" };
const resourceUrl = (shop, station) => {
  const u = new URL(shop);
  for (const [k, v] of Object.entries(forecastQuery("data_daily", station))) u.searchParams.set(k, v);
  return u.href;
};

const NET = "eip155:8453";
const CHAIN_ID = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAYER = `0x${"7".repeat(40)}`;
const SHOP = `0x${"Bb".repeat(20)}`;
const NONCE = `0x${"1F".repeat(32)}`;
const TX = `0x${"aa".repeat(32)}`;
const TX2 = `0x${"bb".repeat(32)}`;
const T0 = 1_800_000_000;
const hex = (n) => `0x${n.toString(16)}`;
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, "0")}`;
const topic = (a) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;

const baseRecord = (o = {}) => ({
  idempotencyKey: "k", resource: "https://a.example/f", network: NET, chainId: CHAIN_ID,
  payer: PAYER.toLowerCase(), payTo: SHOP.toLowerCase(), asset: USDC.toLowerCase(), amount: "3000",
  nonce: NONCE, validAfter: "0", validBefore: String(T0 + 3600), recordedAt: new Date(T0 * 1000 + 500).toISOString(),
  state: "paid", txHash: TX, ...o,
});

function move(from, to, amount, o = {}) {
  return {
    address: USDC.toLowerCase(), topics: [ERC20_TRANSFER_TOPIC, topic(from), topic(to)], data: word(amount),
    blockNumber: hex(o.block ?? 50), transactionHash: (o.tx ?? TX).toLowerCase(), logIndex: hex(o.index ?? 5),
  };
}
function authUsedLog(o = {}) {
  return {
    address: USDC.toLowerCase(),
    topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER), NONCE.toLowerCase()],
    data: "0x",
    blockNumber: hex(o.block ?? 50),
    transactionHash: (o.tx ?? TX).toLowerCase(),
    logIndex: hex(o.index ?? 4),
  };
}

/** Block `i` has timestamp T0 + i (seconds). Final is block `final`. */
function chain({
  final = 80, authUsed = false, logs = {}, receipts = {}, logRange = [], blockTimes = null, failAfter = null, slowMs = 0, wrongChain = false, noFinal = false,
} = {}) {
  const calls = [];
  const timeAt = (n) => (typeof blockTimes === "function" ? blockTimes(n) : blockTimes?.[n] ?? T0 + n);
  const answers = {
    eth_chainId: () => (wrongChain ? "0x1" : hex(CHAIN_ID)),
    eth_getBlockByNumber: ([tag]) => {
      if (tag === "finalized") return noFinal ? null : { number: hex(final), timestamp: hex(timeAt(final)) };
      const num = Number(tag);
      return { timestamp: hex(timeAt(num)), number: hex(num) };
    },
    eth_call: ([{ data }]) => (data.startsWith(AUTHORIZATION_STATE_SELECTOR) ? (authUsed ? word(1) : word(0)) : word(0)),
    eth_getTransactionReceipt: ([h]) => receipts[h.toLowerCase()] ?? receipts[h] ?? null,
    eth_getLogs: ([q]) => {
      const from = Number(q.fromBlock);
      const to = Number(q.toBlock);
      return logRange.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
    },
    ...logs,
  };
  let n = 0;
  const rpc = async (method, params) => {
    calls.push([method, params]);
    if (failAfter !== null && n++ === failAfter) throw new Error("rpc_fail");
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    const fn = answers[method];
    if (!fn) throw new Error(`no ${method}`);
    return fn(params, calls);
  };
  return { rpc, calls, answers };
}

const read = (rpc, record, now = () => Date.now()) => paymentReader({ rpc, nowMs: now })(structuredClone(record));

test("unused authorization: found false with final time", async () => {
  const c = chain({ authUsed: false, final: 90 });
  const out = await read(c.rpc, baseRecord({ txHash: null }));
  assert.deepEqual(out, { found: false, final_block_sec: T0 + 90 });
  assert.ok(!c.calls.some(([m, p]) => m === "eth_getBlockByNumber" && p[0] === "latest"));
});

test("used with txHash: payment to shop", async () => {
  const logs = [authUsedLog(), move(PAYER, SHOP, 3000)];
  const c = chain({
    authUsed: true,
    receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs } },
  });
  const out = await read(c.rpc, baseRecord());
  assert.deepEqual(out, { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("used: txHash points at wrong tx, logs find the real one", async () => {
  const goodLogs = [authUsedLog({ tx: TX2, block: 60 }), move(PAYER, SHOP, 3000, { tx: TX2, block: 60 })];
  const c = chain({
    authUsed: true, final: 100,
    receipts: {
      [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(40), logs: [authUsedLog({ block: 40 })] },
      [TX2.toLowerCase()]: { status: "0x1", blockNumber: hex(60), logs: goodLogs },
    },
    logRange: goodLogs,
  });
  const out = await read(c.rpc, baseRecord({ txHash: TX }));
  assert.deepEqual(out, { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("used without txHash: eth_getLogs path", async () => {
  const goodLogs = [authUsedLog({ block: 55 }), move(PAYER, SHOP, 3000, { block: 55 })];
  const c = chain({ authUsed: true, logRange: goodLogs, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(55), logs: goodLogs } } });
  const out = await read(c.rpc, baseRecord({ txHash: null }));
  assert.deepEqual(out, { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("transfer at the same log index as AuthorizationUsed: null", async () => {
  const logs = [authUsedLog({ index: 4 }), move(PAYER, SHOP, 3000, { index: 4 })];
  const c = chain({ authUsed: true, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs } } });
  assert.equal(await read(c.rpc, baseRecord()), null);
});

test("two transfers same payer: first after AuthorizationUsed wins", async () => {
  const logs = [authUsedLog(), move(PAYER, SHOP, 3000, { index: 5 }), move(PAYER, SHOP, 1, { index: 6 })];
  const c = chain({ authUsed: true, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs } } });
  assert.deepEqual(await read(c.rpc, baseRecord()), { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("other token between authorization and payment: still picks same-asset transfer (gather rule)", async () => {
  const logs = [
    authUsedLog(),
    { address: OTHER.toLowerCase(), topics: [ERC20_TRANSFER_TOPIC, topic(PAYER), topic(SHOP)], data: word(9), blockNumber: hex(50), transactionHash: TX, logIndex: "0x5" },
    move(PAYER, SHOP, 3000, { index: 6 }),
  ];
  const c = chain({ authUsed: true, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs } } });
  assert.deepEqual(await read(c.rpc, baseRecord()), { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("canceled or missing settlement: used on chain but no matching payment → null", async () => {
  const c = chain({ authUsed: true, logRange: [], receipts: {} });
  assert.equal(await read(c.rpc, baseRecord({ txHash: null })), null);
});

test("wrong chain id: null", async () => {
  const c = chain({ wrongChain: true });
  assert.equal(await read(c.rpc, baseRecord()), null);
});

test("unknown network / bad record: null", async () => {
  const c = chain({});
  assert.equal(await read(c.rpc, baseRecord({ network: "eip155:1" })), null);
  assert.equal(await read(c.rpc, baseRecord({ payTo: "bad" })), null);
  for (const amount of ["0x10", "", "-1", 3000]) assert.equal(await read(c.rpc, baseRecord({ amount })), null);
  for (const o of [{ recordedAt: "soon" }, { validBefore: "9".repeat(30) }, { nonce: "0x1" }]) assert.equal(await read(c.rpc, baseRecord(o)), null);
});

test("finalized unreadable: null", async () => {
  const c = chain({ noFinal: true });
  assert.equal(await read(c.rpc, baseRecord()), null);
});

test("receipt after finalized head: null", async () => {
  const logs = [authUsedLog({ block: 200 }), move(PAYER, SHOP, 3000, { block: 200 })];
  const c = chain({ authUsed: true, final: 80, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(200), logs } } });
  assert.equal(await read(c.rpc, baseRecord()), null);
});

test("binary search edges: flat timestamps and block 0", async () => {
  const times = { 0: T0, 1: T0, 2: T0 + 100, 3: T0 + 100 };
  const good = [authUsedLog({ block: 1 }), move(PAYER, SHOP, 3000, { block: 1 })];
  const c = chain({
    authUsed: true, final: 3, blockTimes: (n) => times[n],
    logRange: good,
    receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(1), logs: good } },
  });
  assert.deepEqual(await read(c.rpc, baseRecord({ txHash: null, recordedAt: new Date(T0 * 1000).toISOString(), validBefore: String(T0 + 10) })), { found: true, to: SHOP.toLowerCase(), amount: "3000" });
});

test("reversed block timestamps: null", async () => {
  const c = chain({ authUsed: true, final: 5, blockTimes: (n) => (n < 3 ? T0 + n : T0 + 1) });
  assert.equal(await read(c.rpc, baseRecord({ txHash: null })), null);
});

test("corrupt logs: null", async () => {
  const bad = [authUsedLog(), { address: USDC, logIndex: "nope", blockNumber: hex(50), transactionHash: TX }];
  const c = chain({ authUsed: true, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs: bad } } });
  assert.equal(await read(c.rpc, baseRecord()), null);
});

const PAID = { found: true, to: SHOP.toLowerCase(), amount: "3000" };
const paidChain = (o = {}) => {
  const logs = [authUsedLog(), move(PAYER, SHOP, 3000)];
  return chain({ authUsed: true, logRange: [logs[0]], receipts: { [TX]: { status: "0x1", blockNumber: hex(50), logs } }, ...o });
};

test("each rpc call failing in turn gives null, on every path", async () => {
  const paths = [
    [() => chain({ authUsed: false }), baseRecord({ txHash: null }), (r) => r.found === false],
    [() => paidChain(), baseRecord(), (r) => r.found === true],
    [() => paidChain(), baseRecord({ txHash: null }), (r) => r.found === true],
  ];
  for (const [make, record, right] of paths) {
    const whole = make();
    assert.ok(right(await read(whole.rpc, record)));
    for (let broken = 0; broken < whole.calls.length; broken += 1) {
      for (const bad of [() => null, () => "0x", () => ({}), () => undefined, () => Promise.reject(new Error("down"))]) {
        const c = make();
        let n = 0;
        const out = await read(async (...a) => (n++ === broken ? bad() : c.rpc(...a)), record);
        // A named transaction that is not there sends the reader to the logs, which still hold the payment.
        const elsewhere = typeof record.txHash === "string" && whole.calls[broken][0] === "eth_getTransactionReceipt" && bad.toString() === "() => null";
        assert.deepEqual(out, elsewhere ? PAID : null, `${whole.calls[broken][0]} at ${broken}`);
      }
    }
  }
});

test("a log that cannot be read is never skipped over to the next transfer", async () => {
  const first = move(PAYER, SHOP, 3000, { index: 5 });
  const second = move(PAYER, OTHER, 9, { index: 6 });
  for (const broken of [{ ...first, logIndex: "nope" }, { ...first, topics: null }, { ...first, transactionHash: TX2 }, null]) {
    const c = paidChain({ receipts: { [TX]: { status: "0x1", blockNumber: hex(50), logs: [authUsedLog(), broken, second] } } });
    assert.equal(await read(c.rpc, baseRecord({ txHash: null })), null);
  }
});

test("the transfer that went elsewhere is told as it is", async () => {
  const logs = [authUsedLog(), move(PAYER, OTHER, 9)];
  const c = paidChain({ receipts: { [TX]: { status: "0x1", blockNumber: hex(50), logs } } });
  assert.deepEqual(await read(c.rpc, baseRecord()), { found: true, to: OTHER.toLowerCase(), amount: "9" });
});

test("a node that answers with another block is not searched", async () => {
  const c = paidChain();
  const rpc = async (method, params) => (method === "eth_getBlockByNumber" && params[0] !== "finalized" ? { ...(await c.rpc(method, params)), number: "0x1" } : c.rpc(method, params));
  assert.equal(await read(rpc, baseRecord({ txHash: null })), null);
});

test("two transactions that both claim the authorization: null", async () => {
  const c = paidChain({ logRange: [authUsedLog(), authUsedLog({ tx: TX2, block: 51 })] });
  assert.equal(await read(c.rpc, baseRecord({ txHash: null })), null);
});

test("a failed transaction named by the seller is not the end of the search", async () => {
  const logs = [authUsedLog({ tx: TX2, block: 60 }), move(PAYER, SHOP, 3000, { tx: TX2, block: 60 })];
  const c = chain({ authUsed: true, logRange: [logs[0]], receipts: { [TX]: { status: "0x0", blockNumber: hex(40), logs: [] }, [TX2]: { status: "0x1", blockNumber: hex(60), logs } } });
  assert.deepEqual(await read(c.rpc, baseRecord()), PAID);
});

test("the state and the logs are read at the numbered final block, from 10 minutes before to 10 minutes after", async () => {
  const c = paidChain({ final: 9000, blockTimes: (n) => T0 - 3000 + n, receipts: {}, logRange: [] });
  await read(c.rpc, baseRecord({ txHash: null, validBefore: String(T0 + 60) }));
  assert.deepEqual(c.calls.filter(([m]) => m === "eth_call").map(([, p]) => p[1]), [hex(9000)]);
  const ranges = c.calls.filter(([m]) => m === "eth_getLogs").map(([, [q]]) => [Number(q.fromBlock), Number(q.toBlock), q.topics.length]);
  assert.deepEqual(ranges, [[2400, 3660, 3]]);
  assert.equal(c.calls.filter(([m, p]) => m === "eth_getBlockByNumber" && p[0] === "finalized").length, 1);
});

test("an rpc that never answers ends in null after 60 seconds", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const out = read(() => new Promise(() => {}), baseRecord());
    mock.timers.tick(59_999);
    assert.equal(await Promise.race([out, Promise.resolve("open")]), "open");
    mock.timers.tick(1);
    assert.equal(await out, null);
  } finally {
    mock.timers.reset();
  }
});

test("never sends latest", async () => {
  const c = chain({ authUsed: false });
  await read(c.rpc, baseRecord({ txHash: null }));
  assert.ok(!c.calls.some(([m, p]) => p[0] === "latest"));
});

test("input record is not mutated", async () => {
  const rec = baseRecord();
  const snap = JSON.stringify(rec);
  const c = chain({ authUsed: false });
  await read(c.rpc, rec);
  assert.equal(JSON.stringify(rec), snap);
});

test("200 rpc calls are the most", async () => {
  const c = chain({ authUsed: true, final: 2_000_000, logRange: [] });
  assert.equal(await read(c.rpc, baseRecord({ txHash: null, validBefore: String(T0 + 1_500_000) })), null);
  assert.equal(c.calls.length, 200);
});

test("settle with paymentReader: paid not_delivered, expired not_paid, else unknown", async () => {
  const role = "weather";
  const key = jcsSha256Hex({ type: "vet402.forecast_purchase.v1", role, shop: SHOP_URL, station: AT.station, local_date: AT.local_date });
  const rec = baseRecord({ resource: resourceUrl(SHOP_URL, AT.station), txHash: TX, state: "paid" });
  const purchase = { shop: SHOP_URL, ...AT, at_ms: 0, state: "in_flight", paid_units: 3000, receipt_sha256: null, read: null };
  const journal = createMemoryPaymentJournal();
  await journal.put(key, rec);
  const logs = [authUsedLog(), move(PAYER, SHOP, 3000)];
  const paidRpc = chain({ authUsed: true, final: 200, receipts: { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(50), logs } } }).rpc;
  const mk = (readPayment) => forecastPayer({
    safePay: async () => { throw new Error("no pay"); },
    options: { account: null, fetch: null },
    journal,
    readPayment,
    role,
    shapes: { [SHOP_URL]: "data_daily" },
  });
  assert.equal((await mk(paymentReader({ rpc: paidRpc, nowMs: Date.now })).settle(purchase)).state, "not_delivered");
  const unusedRpc = chain({ authUsed: false, final: 4000 }).rpc;
  assert.equal((await mk(paymentReader({ rpc: unusedRpc, nowMs: Date.now })).settle(purchase)).state, "not_paid");
  assert.equal((await mk(async () => null).settle(purchase)).state, "unknown");
});

test("property: random mini-chains agree with brute force or null", async () => {
  const rand = prng(20270102);
  for (let trial = 0; trial < 40; trial += 1) {
    const final = 20 + Math.floor(rand() * 30);
    const payBlock = 1 + Math.floor(rand() * (final - 1));
    const authUsed = rand() < 0.7;
    const hasPay = authUsed && rand() < 0.8;
    const logs = hasPay ? [authUsedLog({ block: payBlock }), move(PAYER, SHOP, 3000, { block: payBlock })] : [];
    const c = chain({
      authUsed, final,
      receipts: hasPay ? { [TX.toLowerCase()]: { status: "0x1", blockNumber: hex(payBlock), logs } } : {},
      logRange: logs,
    });
    const rec = baseRecord({ txHash: hasPay ? TX : null, validBefore: String(T0 + final + 100) });
    const out = await read(c.rpc, rec);
    const expect = !authUsed ? { found: false, final_block_sec: T0 + final } : hasPay ? { found: true, to: SHOP.toLowerCase(), amount: "3000" } : null;
    assert.deepEqual(out, expect, `trial ${trial}`);
    if (out?.found === false && authUsed) assert.fail("must not say unpaid when used");
    if (out?.found === true && !hasPay) assert.fail("must not say paid when missing");
  }
});
