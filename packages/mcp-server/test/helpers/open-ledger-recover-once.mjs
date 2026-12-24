import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getSpendLedgerSetup,
  resetSpendLedgerEnvForTests,
  SPEND_DIR_ENV,
  SPEND_RULES_ENV,
} from "../../dist/spend-ledger-env.js";

const spendDir = mkdtempSync(join(tmpdir(), "mcp-open-recover-"));
const env = { [SPEND_DIR_ENV]: spendDir, [SPEND_RULES_ENV]: "off" };
resetSpendLedgerEnvForTests();
let firstFailed = false;
try {
  await getSpendLedgerSetup(env);
} catch {
  firstFailed = true;
}
assert.equal(firstFailed, true, "first open should fail");
resetSpendLedgerEnvForTests();
const second = await getSpendLedgerSetup(env);
assert.ok(second.ledger, "second open should succeed");
process.stdout.write("ok\n");