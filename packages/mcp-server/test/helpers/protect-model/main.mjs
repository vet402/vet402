// A small Protect for the acceptance tests of `buy`: the agreed inputs and answers, orders kept in a file, one lock per
// computer, and rows on the real spend ledger. It opens no connection. Every signature is one line in signatures.log,
// and nothing here removes or merges a line. What it does wrong on purpose comes from fake.json, read at every call.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { createFileSpendLedger } from "../../../../sdk/dist/file-spend-ledger.js";
import { paymentRequestKey, spendLedgerRequestKey } from "../../../../sdk/dist/payment-guard.js";
import { spendLedgerCallStart } from "../../../../sdk/dist/spend-ledger.js";
import { barrier } from "../buy-barrier.mjs";

const config = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8"));
const dir = config.orderLedgerDir;
const at = (name) => join(dir, name);
const fake = () => (existsSync(at("fake.json")) ? JSON.parse(readFileSync(at("fake.json"), "utf8")) : {});
const log = (event, more = {}) => appendFileSync(at("calls.jsonl"), `${JSON.stringify({ event, pid: process.pid, ...more })}\n`);
log("start", { env: process.env });
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => log("signal", { s }));
process.stdout.on("error", () => {});
setTimeout(() => process.exit(9), 60_000).unref();

const PAYER = `0x${"dd".repeat(20)}`;
const PAY_TO = `0x${"cc".repeat(20)}`;
const NETWORK = "eip155:8453";
const HASH = /^0x[0-9a-fA-F]{64}$/;
const spend = process.env.VET402_SPEND_DIR;
const ledger = createFileSpendLedger({ dir: spend, rulesPath: null });

const readOrders = () => (existsSync(at("orders.json")) ? JSON.parse(readFileSync(at("orders.json"), "utf8")) : {});
function writeOrder(key, order) {
  const tmp = at(`orders.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ ...readOrders(), [key]: order }));
  renameSync(tmp, at("orders.json"));
}
const keyOf = (a) => `${a.method} ${a.url}`;
const openAtShop = (a) =>
  Object.entries(readOrders()).find(([k, o]) => k !== keyOf(a) && o.state === "open" && new URL(o.url).origin === new URL(a.url).origin)?.[1];

async function locked(work) {
  if (fake().noLock) return work();
  for (const end = Date.now() + 30_000; ;) {
    try {
      mkdirSync(at("lock"));
      writeFileSync(at("lock-owner"), String(process.pid));
      break;
    } catch {
      // The owner is gone: its lock is removed.
      try {
        process.kill(Number(readFileSync(at("lock-owner"), "utf8")), 0);
      } catch (e) {
        if (e.code === "ESRCH") rmSync(at("lock"), { recursive: true, force: true });
      }
      if (Date.now() > end) throw new Error("lock");
      await wait(3);
    }
  }
  try {
    return await work();
  } finally {
    rmdirSync(at("lock"));
  }
}

/** Ends this process once at the named point. */
function crash(point) {
  if (fake().crash !== point || existsSync(at("crashed"))) return;
  writeFileSync(at("crashed"), "");
  log("crash", { point });
  process.exit(3);
}

const INPUTS = {
  protect_order: ["url", "method"],
  protect_quote: ["url", "method", "max_usd"],
  protect_pay: ["url", "method", "max_usd", "resume_only", "buy_again", "call_started_at_ms", "call_finished_ids", "privacy_level", "relay", "job_keys"],
};
function wrongInput(name, a) {
  const unknown = Object.keys(a).find((k) => !INPUTS[name]?.includes(k));
  if (unknown !== undefined) return `unknown input ${unknown}`;
  if (typeof a.url !== "string" || !["GET", "POST"].includes(a.method)) return "url and method are required";
  if (name !== "protect_order" && !(typeof a.max_usd === "number" && a.max_usd > 0)) return "max_usd is required";
  if (name !== "protect_pay") return null;
  if (a.privacy_level !== "none" || a.relay !== "none") return "privacy_level and relay must be none";
  if (a.resume_only !== undefined && a.buy_again !== undefined) return "resume_only and buy_again do not go together";
  if (a.buy_again !== undefined && !(typeof a.buy_again === "string" && HASH.test(a.buy_again))) return "buy_again is not a number of an order";
  const t = a.call_started_at_ms;
  if (t !== undefined && !(Number.isInteger(t) && t <= Date.now() && t >= Date.now() - 600_000)) return "call_started_at_ms is out of range";
  return null;
}

function order(a) {
  const f = fake();
  const n = f.openAfterOrders === undefined ? 0 : readFileSync(at("calls.jsonl"), "utf8").split('"name":"protect_order"').length - 1;
  if (f.openAfterOrders !== undefined && n > f.openAfterOrders) return { state: "open", paymentInfoHash: `0x${"ee".repeat(32)}` };
  const own = readOrders()[keyOf(a)];
  const other = openAtShop(a);
  if (own?.state === "open" || (own !== undefined && other === undefined)) return { state: own.state, paymentInfoHash: own.hash };
  if (other !== undefined) return { state: "open", paymentInfoHash: other.hash, url: other.url, method: other.method };
  return { state: "none", paymentInfoHash: null };
}

function quote(a) {
  const f = fake();
  const price = f.price ?? 0.01;
  const no = (reason) => ({ available: false, reason, amount_usd: null, network: null, refund: "none", refund_decided_within_sec: null, required_keys: null });
  const base = order(a).state === "open" ? no("order_open") : price > a.max_usd ? no("amount_out_of_range") : {
    available: true, reason: "ok", amount_usd: price, network: NETWORK, refund: "full_if_not_delivered", refund_decided_within_sec: 900, required_keys: ["REQUIRED_KEY_TEXT"],
  };
  return { ...base, ...f.quote };
}

async function closeRow(o) {
  if (o.rowId === null || fake().rowStays === true) return;
  await ledger.finishPayment({ nowMs: Date.now(), rowId: o.rowId, outcome: { kind: "settled", delivered: true } });
}

async function resume(a) {
  const o = readOrders()[keyOf(a)];
  if (o === undefined) return { paid: false, signedNow: false, nothingToResume: true };
  await closeRow(o);
  if (o.state === "open") writeOrder(keyOf(a), { ...o, state: "paid" });
  return o.state === "returned"
    ? { paid: false, signedNow: false, paymentInfoHash: o.hash }
    : { paid: true, signedNow: false, paymentInfoHash: o.hash, body: `CONTENT OF ${o.url}`, spendRowId: o.rowId };
}

// The rows that were already settled when the caller started. A row settled later stays outside, so it stops the payment.
async function callStartAt(atMs, given) {
  if (given !== undefined) return { atMs, finishedIds: given };
  const { finishedIds } = await spendLedgerCallStart(ledger);
  if (finishedIds === null) return { atMs, finishedIds: null };
  const file = join(spend, "ledger-v1.json");
  const rows = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).rows : [];
  const before = new Set(rows.filter((row) => row.state === "settled" && row.updatedAt < atMs).map((row) => row.id));
  return { atMs, finishedIds: finishedIds.filter((id) => before.has(id)) };
}

async function pay(a) {
  if (a.resume_only === true) return resume(a);
  const own = readOrders()[keyOf(a)];
  if (a.buy_again === undefined ? own !== undefined : own?.hash !== a.buy_again || own.state === "open") return resume(a);
  if (openAtShop(a) !== undefined) return { paid: false, signedNow: false, refusal: "E_ORDER_OPEN" };
  crash("before_row");
  const request = { url: a.url, method: a.method, ...(a.method === "POST" ? { body: "{}" } : {}) };
  const key = await paymentRequestKey({ network: NETWORK, payer: PAYER, resource: a.url, request });
  const host = new URL(a.url).host;
  const resourceId = createHash("sha256").update(keyOf(a)).digest("hex");
  const repeating = typeof a.buy_again === "string" && own?.hash?.toLowerCase() === a.buy_again.toLowerCase();
  const callStart = a.call_started_at_ms === undefined ? undefined : await callStartAt(a.call_started_at_ms, a.call_finished_ids);
  const row = await ledger.reservePayment({
    nowMs: Date.now(), amountMicros: String(Math.round((fake().price ?? 0.01) * 1e6)), network: NETWORK, testnet: false, payer: PAYER, payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", host, resourceId, requestKey: await spendLedgerRequestKey(key, false, NETWORK, PAYER),
    named: false, jobKeys: [], evm: null, svm: null, tool: "protect_pay",
    intent: { payTo: PAY_TO, host, resourceId, recommendation: "ALLOW", deliveryRate: 1 },
    ...(a.buy_again === undefined ? {} : { allowRepeatPayment: true, ...(repeating && own?.rowId ? { repeatOfRowId: own.rowId } : {}) }),
    ...(callStart === undefined ? {} : { callStart }),
  });
  if (!row.ok) {
    log("refused", { why: String(row.refusal?.message ?? row.refusal) });
    return { paid: false, signedNow: false, refusal: "E_SPEND_LEDGER" };
  }
  crash("after_row");
  const o = { url: a.url, method: a.method, state: "open", rowId: row.rowId, hash: `0x${createHash("sha256").update(randomUUID()).digest("hex")}` };
  writeOrder(keyOf(a), o);
  appendFileSync(join(dir, "signatures.log"), `protect ${keyOf(a)}\n`);
  crash("after_sign");
  // Paid to the seller, with the row left open for the next call.
  if (fake().rowStays === undefined) await closeRow(o);
  else await ledger.finishPayment({ nowMs: Date.now(), rowId: row.rowId, outcome: "unknown" });
  writeOrder(keyOf(a), { ...o, state: "paid" });
  crash("before_answer");
  return { paid: true, signedNow: true, paymentInfoHash: o.hash, body: `CONTENT OF ${a.url}`, spendRowId: row.rowId };
}

async function answer(name, a) {
  log("call", { name, args: a });
  const wrong = wrongInput(name, a);
  if (wrong !== null) {
    log("wrong_input", { name, wrong });
    return { error: wrong };
  }
  const f = fake();
  await barrier(dir);
  if (name === "protect_order") {
    if (f.secondOrderDelayMs && readFileSync(at("calls.jsonl"), "utf8").split('"name":"protect_order"').length > 2) {
      writeFileSync(at("ordering"), "");
      // Until the test says so, or for the longest time at most.
      for (const end = Date.now() + f.secondOrderDelayMs; !existsSync(at("go-on")) && Date.now() < end;) await wait(5);
    }
    return order(a);
  }
  if (name === "protect_quote") {
    if (f.quoteDelayMs) {
      writeFileSync(at("quoting"), "");
      await wait(f.quoteDelayMs);
    }
    return quote(a);
  }
  // Until the test lets it go on ("late" in buy-host.mjs), so that no test races against a length of time.
  const hold = async () => { for (const end = Date.now() + 30_000; !existsSync(at("go-pay"));) { if (Date.now() > end) throw new Error("go-pay was not created in 30 seconds"); await wait(5); } };
  if (f.holdPay === "before_sign") await hold();
  if (f.waitBeforePayMs) await wait(f.waitBeforePayMs);
  const done = f.payRaw === undefined ? await locked(() => pay(a)) : f.payRaw;
  if (f.holdPay === "after_sign") await hold();
  if (f.payDelayMs) await wait(f.payDelayMs);
  return { ...done, ...f.payExtra };
}

let running = 0;
let closed = false;
const leave = () => { if (closed && running === 0) process.exit(0); };
const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("close", () => { closed = true; leave(); });
lines.on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  running += 1;
  const result = method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "vet402-protect-buyer", version: "9.9.9" } }
    : method === "tools/list" ? { tools: [...Object.keys(INPUTS), "protect_status"].map((name) => ({ name, inputSchema: { type: "object", properties: Object.fromEntries((INPUTS[name] ?? []).map((k) => [k, {}])) } })) }
      : { content: [{ type: "text", text: JSON.stringify(await answer(params.name, params.arguments).catch((e) => { log("threw", { why: String(e) }); return { error: "internal" }; })) }] };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  running -= 1;
  leave();
});
