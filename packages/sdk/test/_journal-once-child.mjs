// One process of the tests in journal-once.test.mjs. It shares a payment folder with the others.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createFilePaymentJournal, setRecordLockPauseAfterGetForTests, setRecordLockPauseAfterPublishForTests, setRecordLockPauseBeforePublishForTests } from "../dist/file-payment-journal.js";
import { withFileLock } from "../dist/file-spend-ledger.js";

const args = JSON.parse(process.argv[2]);
const { dir, mode, me, go, count, rounds, lock, key: oneKey, nonce: oneNonce, pause } = args;
const journal = createFilePaymentJournal(dir);
const nonceOf = (n) => `0x${`${me}${n.toString(16).padStart(8, "0")}`.padStart(64, "0")}`;
const recordOf = (key, nonce) => ({
  idempotencyKey: key, resource: "https://seller-a.test/api/data", network: "eip155:8453", chainId: 8453, payer: `0x${"a1".repeat(20)}`, payTo: `0x${"b2".repeat(20)}`,
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "10000", nonce, validAfter: "0", validBefore: "9999999999", recordedAt: new Date().toISOString(), state: "signing", txHash: null,
});

// No child outlives a test that failed.
setTimeout(() => process.exit(9), 60_000).unref();

if (mode === "hold") {
  await withFileLock(dir, lock, async () => {
    process.stdout.write("held\n");
    await new Promise((resolve) => { setTimeout(resolve, 90_000); });
  });
}
if (mode === "create_one" || mode === "create_pause") {
  const key = oneKey;
  if (pause === "after_get") {
    setRecordLockPauseAfterGetForTests(async (k) => {
      if (k === key) {
        process.stdout.write("paused\n");
        process.kill(process.pid, "SIGSTOP");
      }
    });
  }
  if (pause === "before_publish" || pause === "after_publish") {
    const hook = pause === "before_publish" ? setRecordLockPauseBeforePublishForTests : setRecordLockPauseAfterPublishForTests;
    hook(async (filePath) => {
      if (filePath.endsWith(".json")) {
        process.stdout.write("paused\n");
        process.kill(process.pid, "SIGSTOP");
      }
    });
  }
  const result = await journal.create(key, recordOf(key, oneNonce), null);
  process.stdout.write(JSON.stringify({ result, nonce: oneNonce }));
  process.exit(0);
}
writeFileSync(`${go}.ready-${me}`, "");
while (!existsSync(go) || readFileSync(go, "utf8") === "") await new Promise((resolve) => { setTimeout(resolve, 1); });
const out = [];
if (mode === "create") {
  // Every process asks for the same new keys in the same order.
  for (let n = 0; n < rounds; n += 1) {
    // No process begins a round before every process has come to it, however busy the computer is.
    writeFileSync(`${go}.round-${n}-${me}`, "");
    for (let other = 1; other <= count; other += 1) while (!existsSync(`${go}.round-${n}-${other}`)) { /* spin */ }
    const key = `vet402:request:${n.toString(16).padStart(64, "0")}`;
    out.push(await journal.create(key, recordOf(key, nonceOf(n)), null));
  }
}
if (mode === "replace") {
  // One key. Each process replaces what it last read, and changes its own record once more.
  const key = `vet402:request:${"f".repeat(64)}`;
  for (let n = 0; n < rounds; n += 1) {
    const after = (await journal.get(key))?.nonce ?? null;
    const nonce = nonceOf(n);
    if (!(await journal.create(key, recordOf(key, nonce), after))) continue;
    out.push({ after, nonce });
    await journal.swap(key, { ...recordOf(key, nonce), state: "failed" }, nonce);
  }
}
process.stdout.write(JSON.stringify(out));
