import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runFindAndPayTool } from "../dist/find-and-pay-tool.js";
import { SPEND_DIR_ENV, SPEND_TEST_HOME_ENV } from "../dist/spend-ledger-env.js";
import {
  findBuyWorld,
  makeLedger,
  ledgerDir,
  FIND_JOB,
  SELLER_A,
  SELLER_B,
  basicSeller,
} from "../../sdk/test/_find-and-buy-harness.mjs";
import { API } from "../../sdk/test/_safe-pay-harness.mjs";

const home = process.argv[2];
const startFile = process.argv[3];
process.stderr.write("ready\n");
if (startFile) {
  for (;;) {
    try {
      readFileSync(startFile);
      break;
    } catch {
      /* wait */
    }
  }
}
const w = findBuyWorld({
  [SELLER_A]: basicSeller(0),
  [SELLER_B]: basicSeller(1),
}, { findUrls: [SELLER_A, SELLER_B] });
const ledger = makeLedger(home);
const env = {
  VOUCH_API_URL: API,
  [SPEND_TEST_HOME_ENV]: home,
  [SPEND_DIR_ENV]: ledgerDir(home),
};
const spendSetup = {
  ledger,
  rulesActive: false,
  spendDirOffBlocksPay: false,
  sdkTooOldForRules: false,
  spendRulesEnvInvalid: false,
  spendDirEnvInvalid: false,
  rulesSeenBlocksPay: false,
  spendLedgerPeekUnreadable: false,
  spendLedgerPeekPayUnreadableNotice: false,
};
await runFindAndPayTool({ q: FIND_JOB, mode: "buy" }, { env, signer: w.account, spendSetup, fetch: w.fetch });
process.stdout.write(String(w.signs.length));