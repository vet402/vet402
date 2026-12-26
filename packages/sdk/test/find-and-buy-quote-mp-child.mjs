import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buyFindAndBuy, quoteFindAndBuy } from "../dist/index.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  findBuyWorld,
  makeLedger,
  ledgerDir,
  FIND_JOB,
  SELLER_A,
  basicSeller,
} from "./_find-and-buy-harness.mjs";

const root = process.argv[2];
const quoteId = process.argv[3];
const startFile = process.argv[4];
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
const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
const ledger = makeLedger(root);
if (!quoteId) {
  const q = await quoteFindAndBuy({ q: FIND_JOB }, {
    account: w.account,
    spendDir: ledgerDir(root),
    fetch: w.fetch,
    maxUsd: 1,
  });
  process.stdout.write(q.quoteId);
  process.exit(0);
}
await buyFindAndBuy({ q: FIND_JOB }, {
  account: w.account,
  spendDir: ledgerDir(root),
  spendLedger: ledger,
  fetch: w.fetch,
  quoteId,
  maxUsd: 1,
  allowWarn: true,
});
process.stdout.write(String(w.signs.length));