// One process of the tests in journal-once.test.mjs. It shares a payment folder with the others.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createFilePaymentJournal } from "../dist/file-payment-journal.js";
import { withFileLock } from "../dist/file-spend-ledger.js";

const { dir, mode, me, go, rounds, lock } = JSON.parse(process.argv[2]);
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
writeFileSync(`${go}.ready-${me}`, "");
while (!existsSync(go) || readFileSync(go, "utf8") === "") await new Promise((resolve) => { setTimeout(resolve, 1); });
const startAt = Number(readFileSync(go, "utf8"));
const out = [];
if (mode === "create") {
  // Every process asks for the same new keys in the same order.
  for (let n = 0; n < rounds; n += 1) {
    // All of them begin a round in the same millisecond.
    while (Date.now() < startAt + n * 80) { /* spin */ }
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
