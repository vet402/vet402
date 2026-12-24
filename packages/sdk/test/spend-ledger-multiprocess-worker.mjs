/** Child-process helper for spend-ledger multiprocess tests. */
import { createHash } from "node:crypto";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";

// Settings come as one JSON argument, so this helper adds no environment variable names.
const settings = JSON.parse(process.argv[2] ?? "{}");
const mode = settings.mode;
const dir = settings.dir;
if (!mode || !dir) {
  process.exitCode = 2;
  process.exit(2);
}

const rulesPath = settings.rulesPath || null;
const rulesEnforced = settings.rulesEnforced === "1";
const nowMs = () => Number(settings.nowMs || Date.now());
const host = settings.hostname;

const testing = {};
if (settings.holdLockMs) testing.holdLockMs = Number(settings.holdLockMs);
if (settings.reclaimContinueFile) testing.reclaimContinueFile = settings.reclaimContinueFile;
if (settings.lockWaitMs) testing.lockWaitMs = Number(settings.lockWaitMs);
if (settings.pauseAfterReclaimConfirmMs) {
  testing.pauseAfterReclaimConfirmMs = Number(settings.pauseAfterReclaimConfirmMs);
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
    settings.requestKey ||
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
    const count = Number(settings.count || "20");
    let ok = 0;
    for (let i = 0; i < count; i += 1) {
      const r = await ledger.reservePayment(reserveInput(i));
      if (r.ok) ok += 1;
    }
    process.stdout.write(String(ok));
    return;
  }
  if (mode === "race_two") {
    const round = Number(settings.round || "0");
    const slot = settings.slot;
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