// One of two processes of overlap.test.mjs. Round n starts when the file go-n appears.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safePay } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { earlierPaymentWorld, URL_A } from "./_earlier-payment-world.mjs";

const [spend, dir] = process.argv.slice(2);
const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
say({ ready: true });
for (let round = 0; round < 20; round += 1) {
  while (!existsSync(join(dir, `go-${round}`))) await wait(1);
  const before = w.signs;
  // Each request takes its own time, so in some rounds one call finishes while the other is still checking.
  const slow = Math.random() * 40;
  const r = await safePay(URL_A, undefined, {
    account: w.account, maxUsd: 0.01, spendLedger: createFileSpendLedger({ dir: spend, rulesPath: null }),
    fetch: async (...a) => { await wait(5 + slow * Math.random()); return w.fetch(...a); },
  });
  resetPaymentGuardForTests();
  say({ signs: w.signs - before, status: r.status, codes: r.reasonCodes });
}
