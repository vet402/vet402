/** Child worker for spend-ledger-pay multiprocess / kill tests. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { payOrRefuse } from "../dist/pay-or-refuse.js";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import {
  RESOURCE,
  PAYEE,
  PAYER_ADDR,
  createTestSpendLedger,
  paidPolicy,
  payFetch,
  countedEvmAccount,
  requestKeySalt,
} from "./_spend-ledger-pay-harness.mjs";

const mode = process.env.VET402_SL_PAY_MODE;
const dir = process.env.VET402_SL_PAY_DIR;
if (!mode || !dir) {
  process.exit(2);
}

const maxPerDay = Number(process.env.VET402_SL_PAY_MAX_DAY || "0.10");
const requestKeyLabel = process.env.VET402_SL_PAY_REQ || "shared-req";
const round = process.env.VET402_SL_PAY_ROUND || "0";
const slot = process.env.VET402_SL_PAY_SLOT || "a";
const rpcUrl = process.env.VET402_SL_PAY_RPC || "https://rpc.test.invalid";

const signs = [];
const account =
  mode === "hang_sign"
    ? {
        address: PAYER_ADDR,
        signTypedData: async () => new Promise(() => {}),
      }
    : mode === "refuse_sign"
      ? {
          address: PAYER_ADDR,
          signTypedData: async () => {
            signs.push("x");
            throw new Error("wallet_refused");
          },
        }
      : countedEvmAccount(signs);

const ledger = createTestSpendLedger(dir, maxPerDay);
const { fetch } = payFetch({ rpcUrl });

async function payOnce() {
  resetPaymentGuardForTests();
  const reqKey =
    process.env.VET402_SL_PAY_IDEM ||
    (mode === "same_request" || mode === "hang_sign" || mode === "after_kill_retry"
      ? requestKeySalt(requestKeyLabel)
      : requestKeySalt(`${requestKeyLabel}-${round}-${slot}`));
  return payOrRefuse({
    payee: PAYEE,
    resource: RESOURCE,
    amountUsd: 0.06,
    fetch,
    account,
    policy: paidPolicy(),
    spendLedger: ledger,
    idempotencyKey: reqKey,
    rpcUrl,
  });
}

if (mode === "hang_sign") {
  await payOnce();
  process.stdout.write("hang");
} else if (mode === "after_kill_retry") {
  const r = await payOnce();
  process.stdout.write(String(signs.length));
  process.stdout.write("|");
  process.stdout.write(r.status);
} else {
  const r = await payOnce();
  process.stdout.write(String(signs.length));
  process.stdout.write("|");
  process.stdout.write(r.signed ? "1" : "0");
}