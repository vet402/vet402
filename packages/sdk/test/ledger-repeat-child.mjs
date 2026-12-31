// Child for ledger-repeat test I: fast pays first; slow waits on a file before seller reads.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safePay } from "../dist/index.js";
import { createFileSpendLedger } from "../dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import { earlierPaymentWorld, URL_A } from "./_earlier-payment-world.mjs";

const [spend, dir, slot] = process.argv.slice(2);
const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
const signal = join(dir, "peer-settled");
const go = join(dir, "go");
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const waitFile = async (path) => {
  while (!existsSync(path)) await new Promise((r) => setTimeout(r, 1));
};

say({ ready: true });
await waitFile(go);
const before = w.signs;
const baseFetch = w.fetch;
const fetch =
  slot === "slow"
    ? async (...args) => {
        await waitFile(signal);
        return baseFetch(...args);
      }
    : baseFetch;
const r = await safePay(URL_A, undefined, {
  account: w.account,
  maxUsd: 0.01,
  allowRepeatPayment: true,
  spendLedger: createFileSpendLedger({ dir: spend, rulesPath: null }),
  fetch,
  rpcUrl: null,
  chainCheckMs: 0,
});
if (slot === "fast" && r.signed) writeFileSync(signal, "1");
resetPaymentGuardForTests();
say({ signs: w.signs - before, status: r.status, codes: r.reasonCodes, signed: r.signed });