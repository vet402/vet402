import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { ERC20_TRANSFER_TOPIC } from "../dist/pay-or-refuse.js";
import { gatherPurchase } from "../dist/purchase-sheet/gather.js";
import { purchaseSheet } from "../dist/purchase-sheet/sheet.js";
import { AUTHORIZATION_USED_TOPIC } from "../dist/safe-pay-journal.js";
import { sha256Hex, signSafePayReceipt, ZERO_BYTES32 } from "../dist/safe-pay-receipt.js";

const PAYER = privateKeyToAccount(`0x${"7".repeat(64)}`);
const SHOP = `0x${"Bb".repeat(20)}`;
const OTHER = `0x${"c".repeat(40)}`;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const NET = "eip155:8453";
const URL = "https://shop.example/v1/q?a=1";
const TX = `0x${"aA".repeat(32)}`;
const BACK = `0x${"bb".repeat(32)}`;
const NONCE = `0x${"1F".repeat(32)}`;
const T = 1_800_000_000;
const PAID = 100;
const hex = (n) => `0x${n.toString(16)}`;
const topic = (a) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, "0")}`;
const move = (from, to, amount, o = {}) => ({ address: USDC.toLowerCase(), topics: [ERC20_TRANSFER_TOPIC, topic(from), topic(to)], data: word(amount), blockNumber: hex(PAID), transactionHash: TX.toLowerCase(), logIndex: "0x5", ...o });
const used = (o = {}) => move(PAYER.address, SHOP, 0, { topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER.address), NONCE.toLowerCase()], data: "0x", logIndex: "0x4", ...o });
const back = (amount, o = {}) => move(SHOP, PAYER.address, amount, { blockNumber: hex(PAID + 5), transactionHash: BACK, logIndex: "0x0", ...o });

const accept = (o = {}) => ({ scheme: "exact", network: NET, asset: USDC, payTo: SHOP, amount: "10000", ...o });
const header = (...accepts) => Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: URL }, accepts })).toString("base64");
const signed = async (o = {}, h = header(accept({ amount: "1" }), accept())) => signSafePayReceipt(PAYER, {
  resource: URL, method: "GET", network: NET, asset: USDC, payTo: SHOP, amount: "10000", payer: PAYER.address, txHash: TX, challengeSha256: await sha256Hex(h),
  responseStatus: 200, bodySha256: await sha256Hex("{}"), verdict: "ALLOW", delivered: true, issuedAt: T, ...o,
}, h);
const journal = (o = {}) => ({
  idempotencyKey: "job-1", resource: URL, network: NET, chainId: 8453, payer: PAYER.address.toLowerCase(), payTo: SHOP.toLowerCase(), asset: USDC.toLowerCase(), amount: "10000",
  nonce: NONCE, validAfter: "0", validBefore: String(T + 60), recordedAt: new Date(T * 1000 + 700).toISOString(), state: "paid", txHash: TX, ...o,
});
/** A chain in a few lines. `o` replaces the answer to one method. */
function chain({ logs = [used(), move(PAYER.address, SHOP, 10_000)], later = [], head = PAID + 20, final = PAID + 10, ...o } = {}) {
  const calls = [];
  const answers = {
    eth_chainId: () => "0x2105",
    eth_blockNumber: () => hex(head),
    eth_getTransactionReceipt: () => ({ status: "0x1", blockNumber: hex(PAID), logs }),
    eth_getBlockByNumber: ([tag]) => (tag === "finalized" ? { number: hex(final) } : { timestamp: hex(T + Number(tag) - PAID) }),
    eth_getLogs: ([q]) => later.filter((l) => Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock)),
    ...o,
  };
  return Object.assign(async (method, params) => (calls.push(method), answers[method](params)), { calls });
}
const gather = async (rpc = chain(), o = {}) => gatherPurchase({ receipt: await signed(o.receipt, o.header), journal: journal(o.journal), lookForRefund: o.look ?? true }, { rpc, nowMs: Date.now, ...o.deps });
const good = async (...args) => {
  const r = await gather(...args);
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = purchaseSheet(r.parts);
  assert.equal(s.ok, true, JSON.stringify(s));
  return { ...r, sheet: s.sheet, notes: r.notes.filter((n) => n !== "offer_time_from_journal") };
};
const said = ({ sheet, notes }) => [sheet.outcome, sheet.paid_units, sheet.returned_units, notes];
const fail = () => { throw new Error("secret words"); };

test("gather: five ends of a purchase reach the sheet", async () => {
  assert.deepEqual(said(await good()), ["delivered", "10000", "0", []]);
  assert.deepEqual(said(await good(chain(), { receipt: { responseStatus: 500 } })), ["paid_not_delivered", "10000", "0", []]);
  assert.deepEqual(said(await good(chain({ later: [back(10_000)] }))), ["refunded", "10000", "10000", ["refund_matched_by_address"]]);
  assert.deepEqual(said(await good(chain({ later: [back(3_000)] }))), ["partly_refunded", "10000", "3000", ["refund_matched_by_address"]]);
  assert.deepEqual(said(await good(chain(), { receipt: { responseStatus: 0, bodySha256: ZERO_BYTES32 } })), ["paid_answer_unknown", "10000", "0", []]);
});

test("gather: the parts carry what was read and null for what was not", async () => {
  const { parts } = await good();
  assert.deepEqual(parts, {
    offer: { url: URL, method: "GET", network: NET, asset: USDC, pay_to: SHOP, amount: "10000", at_ms: T * 1000 },
    decision: { url: URL, method: "GET", network: NET, verdict: "ALLOW", as_of_ms: T * 1000, signature: "not_checked" },
    approval: null,
    payment: { network: NET, tx: TX.toLowerCase(), asset: USDC, from: PAYER.address, to: SHOP, amount: "10000", at_ms: T * 1000, final: true },
    answer: { status: 200, sha256: (await sha256Hex("{}")).slice(2), bytes: null, at_ms: T * 1000 },
    delivery_proof: null,
    refund: "none",
  });
  const bare = (await good(chain(), { receipt: { verdict: "", bodySha256: ZERO_BYTES32 } })).parts;
  assert.deepEqual([bare.decision, bare.answer.sha256], [null, null]);
});

test("gather: records that do not belong together stop it before the chain is read", async () => {
  const rpc = chain();
  const wrong = async (problem, o) => assert.deepEqual(await gather(rpc, o), { ok: false, problems: [problem] }, JSON.stringify(o));
  for (const o of [{ amount: "10001" }, { payTo: OTHER }, { payer: OTHER }, { asset: OTHER }, { resource: `${URL}&b=2` }, { network: "eip155:42220" }, { nonce: "0x1" }, { recordedAt: "soon" }]) await wrong("journal_differs", { journal: o });
  for (const o of [{ amount: "9999" }, { payTo: OTHER }, { asset: OTHER }, { network: "eip155:42220" }]) await wrong("offer_not_in_402", { header: header(accept(o)) });
  await wrong("offer_not_in_402", { header: header() });
  await wrong("network_not_supported", { receipt: { network: "eip155:999999" }, journal: { network: "eip155:999999" } });
  await wrong("receipt_not_valid", { deps: { verifyReceipt: async () => ({ valid: false }) } });
  await wrong("input", { deps: { verifyReceipt: fail } });
  const receipt = await signed();
  const trap = Object.defineProperty(journal(), "payer", { enumerable: true, get: fail });
  assert.deepEqual(await gatherPurchase({ receipt, journal: trap, lookForRefund: true }, { rpc, nowMs: Date.now }), { ok: false, problems: ["input"] });
  receipt.message.amount = "1";
  assert.deepEqual(await gatherPurchase({ receipt, journal: journal({ amount: "1" }), lookForRefund: true }, { rpc, nowMs: Date.now }), { ok: false, problems: ["receipt_not_valid"] });
  for (const input of [null, undefined, {}, { receipt, journal: null }]) assert.equal((await gatherPurchase(input, { rpc, nowMs: Date.now })).ok, false);
  assert.deepEqual(rpc.calls, []);
});

test("gather: a payment that is not on the chain is not the same as a chain that cannot be read", async () => {
  const mine = move(PAYER.address, SHOP, 10_000);
  for (const [name, rpc] of Object.entries({
    noReceipt: chain({ eth_getTransactionReceipt: () => null }),
    reverted: chain({ eth_getTransactionReceipt: () => ({ status: "0x0", blockNumber: hex(PAID), logs: [used(), mine] }) }),
    noAuthorization: chain({ logs: [mine] }),
    otherNonce: chain({ logs: [used({ topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER.address), word(1)] }), mine] }),
    otherPayer: chain({ logs: [used({ topics: [AUTHORIZATION_USED_TOPIC, topic(OTHER), NONCE.toLowerCase()] }), mine] }),
    otherTokenUsed: chain({ logs: [used({ address: OTHER }), mine] }),
    otherToken: chain({ logs: [used(), { ...mine, address: OTHER }] }),
    otherShop: chain({ logs: [used(), move(PAYER.address, OTHER, 10_000)] }),
    fromOther: chain({ logs: [used(), move(OTHER, SHOP, 10_000)] }),
    notAnAuthorization: chain({ logs: [used({ topics: [word(1), topic(PAYER.address), NONCE.toLowerCase()] }), mine] }),
    notATransfer: chain({ logs: [used(), { ...mine, topics: [word(1), ...mine.topics.slice(1)] }] }),
  })) {
    const r = await good(rpc);
    assert.deepEqual([...said(r), r.parts.payment, r.parts.refund], ["not_proven", null, null, ["payment_not_found"], null, null], name);
  }
  for (const [name, rpc] of Object.entries({
    down: fail,
    words: async () => "not json",
    otherChain: chain({ eth_chainId: () => "0xa4ec" }),
    receiptDown: chain({ eth_getTransactionReceipt: fail }),
    noStatus: chain({ eth_getTransactionReceipt: () => ({ logs: [] }) }),
    unknownStatus: chain({ eth_getTransactionReceipt: () => ({ status: "0x2", logs: [used(), mine] }) }),
    noLogs: chain({ eth_getTransactionReceipt: () => ({ status: "0x1" }) }),
    brokenLog: chain({ logs: [used(), null] }),
    brokenIndex: chain({ logs: [used(), { ...mine, logIndex: null }] }),
    brokenAmount: chain({ logs: [used(), { ...mine, data: "0x" }] }),
    logOfOtherTx: chain({ logs: [used(), { ...mine, transactionHash: BACK }] }),
    noBlock: chain({ eth_getBlockByNumber: () => null }),
  })) {
    const r = await good(rpc);
    assert.deepEqual([...said(r), r.parts.payment, r.parts.refund], ["not_proven", null, null, ["payment_not_read"], null, null], name);
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
  assert.deepEqual((await good(null)).notes, ["payment_not_looked_up"]);
  const rpc = chain();
  assert.deepEqual([(await good(rpc, { receipt: { txHash: "" } })).notes, rpc.calls], [["payment_not_looked_up"], []]);
});

test("gather: the payment is the transfer of this authorization, at its real amount", async () => {
  const two = [move(PAYER.address, SHOP, 77, { logIndex: "0x1" }), used(), move(PAYER.address, SHOP, 10_000), used({ logIndex: "0x6", topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER.address), word(2)] }), move(PAYER.address, SHOP, 88, { logIndex: "0x7" })];
  for (const logs of [two, [...two].reverse()]) assert.deepEqual(said(await good(chain({ logs }))), ["delivered", "10000", "0", []]);
  // This authorization paid another shop. The next one, of the same payer, paid this shop.
  const other = [used(), move(PAYER.address, OTHER, 10_000), used({ logIndex: "0x6", topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER.address), word(2)] }), move(PAYER.address, SHOP, 10_000, { logIndex: "0x7" })];
  const r = await good(chain({ logs: other }));
  assert.equal(r.parts.payment, null);
  assert.ok(r.notes.includes("payment_not_found"));
  const between = [used({ logIndex: "0x1" }), move(PAYER.address, OTHER, 1, { address: OTHER, logIndex: "0x2" }), move(PAYER.address, OTHER, 1, { topics: [word(1), topic(PAYER.address), topic(OTHER)], logIndex: "0x3" }), move(OTHER, SHOP, 1, { logIndex: "0x4" }), move(PAYER.address, SHOP, 10_000)];
  assert.deepEqual(said(await good(chain({ logs: between }))), ["delivered", "10000", "0", []], "only a transfer of this token by this payer counts");
  const less = await good(chain({ logs: [used(), move(PAYER.address, SHOP, 9_999)] }));
  assert.deepEqual([less.parts.payment.amount, less.sheet.outcome], ["9999", "contradicts"]);
});

test("gather: a payment that is not final is not proven", async () => {
  for (const o of [{ final: PAID - 1 }, { eth_getBlockByNumber: ([tag]) => (tag === "finalized" ? fail() : { timestamp: hex(T) }) }, { eth_getBlockByNumber: ([tag]) => (tag === "finalized" ? { number: `0x${"ff".repeat(32)}` } : { timestamp: hex(T) }) }]) {
    const r = await good(chain(o));
    assert.deepEqual([r.parts.payment.final, r.parts.payment.amount, r.sheet.outcome], [false, "10000", "not_proven"]);
  }
  assert.equal((await good(chain({ final: PAID }))).parts.payment.final, true);
});

test("gather: no refund is said only after every block was read", async () => {
  for (const [name, o] of Object.entries({
    down: { eth_getLogs: fail }, notAList: { eth_getLogs: () => null }, brokenRow: { eth_getLogs: () => [{}] }, rowWithoutAmount: { later: [back(1, { data: "0x" })] },
    behind: { head: PAID - 1 }, noHead: { eth_blockNumber: () => null }, noTime: { later: [back(1)], eth_getBlockByNumber: ([tag]) => (tag === "finalized" ? { number: hex(PAID) } : Number(tag) === PAID ? { timestamp: hex(T) } : null) },
  })) {
    const r = await good(chain(o));
    assert.deepEqual([r.parts.refund, r.sheet.returned_units, r.notes, r.sheet.paid_units], [null, null, ["refund_not_read"], "10000"], name);
  }
  const long = chain({ head: PAID + 50_000, later: [back(10_000, { blockNumber: hex(PAID + 49_999) })] });
  assert.equal((await good(long)).parts.refund.amount, "10000");
  assert.ok(long.calls.filter((c) => c === "eth_getLogs").length > 1, "a long range is read in pieces");
  const unasked = chain({ later: [back(10_000)] });
  assert.deepEqual([(await good(unasked, { look: false })).parts.refund, unasked.calls.includes("eth_getLogs")], [null, false]);
});

test("gather: only a transfer back after the payment is a refund, and the first one counts", async () => {
  const here = { blockNumber: hex(PAID) };
  for (const [name, log] of Object.entries({
    before: back(10_000, { ...here, logIndex: "0x3" }), zero: back(0), otherToken: back(10_000, { address: OTHER }), toOther: move(SHOP, OTHER, 1, { blockNumber: hex(PAID + 1) }), fromOther: move(OTHER, PAYER.address, 1, { blockNumber: hex(PAID + 1) }),
  })) assert.equal((await good(chain({ later: [log] }))).parts.refund, "none", name);
  assert.equal((await good(chain({ later: [back(10_000, { ...here, logIndex: "0x9" })] }))).sheet.outcome, "refunded", "later in the same block");
  const r = await good(chain({ later: [back(2, { logIndex: "0x2" }), back(1, { logIndex: "0x1" }), back(3, { blockNumber: hex(PAID + 4) })] }));
  assert.deepEqual([r.parts.refund.amount, r.notes], ["3", ["refund_matched_by_address", "more_than_one_transfer_back"]]);
  assert.equal((await good(chain({ later: [back(10_001)] }))).sheet.outcome, "contradicts");
});

test("gather: a change to the input while it runs changes nothing", async () => {
  const input = { receipt: await signed(), journal: journal(), lookForRefund: true };
  const before = await gatherPurchase(input, { rpc: chain(), nowMs: Date.now });
  const verifyReceipt = async () => {
    input.journal.nonce = word(9);
    input.receipt.message.amount = "1";
    return { valid: true };
  };
  assert.deepEqual(await gatherPurchase(input, { rpc: chain(), nowMs: Date.now, verifyReceipt }), before);
});
