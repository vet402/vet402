import { trackMkdtempChild } from "./mkdtemp-track-child.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSpendLedgerSetup, SPEND_DIR_ENV, SPEND_RULES_ENV } from "../../dist/spend-ledger-env.js";
import { payOrRefuse } from "../../../sdk/dist/index.js";
import { resetPaymentGuardForTests } from "../../../sdk/dist/payment-guard.js";
import { countedEvmAccount, payFetch, paidPolicy, PAYEE, RESOURCE } from "../../../sdk/test/_spend-ledger-pay-harness.mjs";

const RPC_TEST = "https://rpc.test.invalid";

const spendDir = trackMkdtempChild(mkdtempSync(join(tmpdir(), "mcp-open-recover-")));
const env = { [SPEND_DIR_ENV]: spendDir, [SPEND_RULES_ENV]: "off" };
let firstFailed = false;
try {
  await getSpendLedgerSetup(env);
} catch {
  firstFailed = true;
}
assert.equal(firstFailed, true, "first open should fail");
const second = await getSpendLedgerSetup(env);
assert.ok(second.ledger, "second open should succeed");

const signs = [];
resetPaymentGuardForTests();
const { fetch } = payFetch({});
const paid = await payOrRefuse({
  payee: PAYEE,
  resource: RESOURCE,
  amountUsd: 0.06,
  fetch,
  account: countedEvmAccount(signs),
  policy: paidPolicy(),
  spendLedger: second.ledger,
  idempotencyKey: "open-ledger-recover-once",
  rpcUrl: RPC_TEST,
});
assert.equal(paid.signed, true);
assert.equal(signs.length, 1);

process.stdout.write("ok\n");