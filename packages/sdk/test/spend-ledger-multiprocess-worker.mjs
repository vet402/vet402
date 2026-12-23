/** Child-process helper for spend-ledger multiprocess tests. */
import { createHash } from "node:crypto";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";

const mode = process.env.VET402_SPEND_WORKER_MODE;
const dir = process.env.VET402_SPEND_DIR;
if (!mode || !dir) {
  process.exitCode = 2;
  process.exit(2);
}

const rulesPath = process.env.VET402_SPEND_RULES_PATH || null;
const rulesEnforced = process.env.VET402_SPEND_RULES_ENFORCED === "1";
const nowMs = () => Number(process.env.VET402_SPEND_NOW_MS || Date.now());
const host = process.env.VET402_SPEND_HOSTNAME;

const testing = {};
if (process.env.VET402_SPEND_HOLD_LOCK_MS) testing.holdLockMs = Number(process.env.VET402_SPEND_HOLD_LOCK_MS);
if (process.env.VET402_SPEND_RECLAIM_CONTINUE) testing.reclaimContinueFile = process.env.VET402_SPEND_RECLAIM_CONTINUE;
if (process.env.VET402_SPEND_LOCK_WAIT_MS) testing.lockWaitMs = Number(process.env.VET402_SPEND_LOCK_WAIT_MS);
if (process.env.VET402_SPEND_PAUSE_AFTER_RECLAIM_MS) {
  testing.pauseAfterReclaimConfirmMs = Number(process.env.VET402_SPEND_PAUSE_AFTER_RECLAIM_MS);
}

const ledger = createFileSpendLedger({
  dir,
  rulesPath,
  rulesEnforced,
  nowMs,
  ...(host ? { hostname: host } : {}),
  ...(Object.keys(testing).length > 0 ? { testing } : {}),
});

const PAY_TO = `0x${"bb".repeat(20)}`;
const PAYER = `0x${"aa".repeat(20)}`;

function rk(label) {
  return createHash("sha256").update(String(label)).digest("hex");
}

function intent() {
  return {
    payTo: PAY_TO,
    host: "api.example.com",
    resourceId: "r1",
    recommendation: "ALLOW",
    deliveryRate: 0.99,
  };
}

function reserveInput(i, amountUsd = 0.06) {
  const micros = String(Math.round(amountUsd * 1_000_000));
  const requestKey =
    process.env.VET402_SPEND_REQUEST_KEY ||
    rk(`req-${process.pid}-${i}`);
  return {
    nowMs: nowMs(),
    amountMicros: micros,
    network: "eip155:8453",
    testnet: false,
    payer: PAYER,
    payTo: PAY_TO,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    host: "api.example.com",
    resourceId: "r1",
    requestKey,
    named: false,
    jobKeys: [],
    evm: null,
    svm: null,
    tool: "test",
    intent: intent(),
  };
}

async function run() {
  if (mode === "reserve_batch") {
    const count = Number(process.env.VET402_SPEND_COUNT || "20");
    let ok = 0;
    for (let i = 0; i < count; i += 1) {
      const r = await ledger.reservePayment(reserveInput(i));
      if (r.ok) ok += 1;
    }
    process.stdout.write(String(ok));
    return;
  }
  if (mode === "race_two") {
    const round = Number(process.env.VET402_SPEND_ROUND || "0");
    const slot = process.env.VET402_SPEND_SLOT;
    const r = await ledger.reservePayment({
      ...reserveInput(round),
      requestKey: rk(`race-${round}-${slot}`),
    });
    process.stdout.write(r.ok ? "1" : "0");
    return;
  }
  if (mode === "hold_lock") {
    const r = await ledger.reservePayment(reserveInput(0));
    process.stdout.write(r.ok ? "1" : r.refusal.code);
    return;
  }
  if (mode === "reclaim_wait") {
    const r = await ledger.reservePayment(reserveInput(0));
    process.stdout.write(r.ok ? "1" : "0");
    return;
  }
  process.exitCode = 2;
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});