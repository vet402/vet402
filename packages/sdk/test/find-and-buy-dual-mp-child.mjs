import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buyFindAndBuy } from "../dist/index.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  findBuyWorld,
  makeLedger,
  ledgerDir,
  FIND_JOB,
  SELLER_A,
  SELLER_B,
  basicSeller,
} from "./_find-and-buy-harness.mjs";

const root = process.argv[2];
const startFile = process.argv[3];
process.stderr.write("ready\n");
if (startFile) {
  for (;;) {
    try {
      readFileSync(startFile);
      break;
    } catch {
      /* wait for coordinator */
    }
  }
}
resetPaymentGuardForTests();
const w = findBuyWorld({
  [SELLER_A]: basicSeller(0),
  [SELLER_B]: basicSeller(1),
}, { findUrls: [SELLER_A, SELLER_B] });
const ledger = makeLedger(root);
await buyFindAndBuy({ q: FIND_JOB }, {
  account: w.account,
  spendDir: ledgerDir(root),
  spendLedger: ledger,
  fetch: w.fetch,
  maxUsd: 1,
  allowWarn: true,
});
process.stdout.write(String(w.signs.length));