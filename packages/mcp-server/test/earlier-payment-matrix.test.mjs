// What a second call of each payment tool does about an earlier payment whose result was unclear, for every chain and
// every place the record can live. The table: signatures made in total, and what the tool says happened to the money.
import "../../sdk/test/_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { runFindAndPayTool } from "../dist/find-and-pay-tool.js";
import { payIfTrusted } from "../dist/pay-if-trusted.js";
import { runSafePayTool } from "../dist/safe-pay-tool.js";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { SPEND_DIR_ENV, SPEND_TEST_HOME_ENV } from "../dist/spend-ledger-env.js";
import { createFileSpendLedger } from "../../sdk/dist/file-spend-ledger.js";
import { resetPaymentGuardForTests } from "../../sdk/dist/payment-guard.js";
import { CHAIN_STATES, earlierPaymentWorld, SOL_RPC, tempFolder, URL_A } from "../../sdk/test/_earlier-payment-world.mjs";

const Q = "weather";
const setupOf = (ledger) => ({
  ledger, rulesActive: false, spendDirOffBlocksPay: false, sdkTooOldForRules: false, spendRulesEnvInvalid: false,
  spendDirEnvInvalid: false, rulesSeenBlocksPay: false, spendLedgerPeekUnreadable: false, spendLedgerPeekPayUnreadableNotice: false,
});
const findDeps = (c) => ({
  env: { [SPEND_TEST_HOME_ENV]: c.folder.dir, [SPEND_DIR_ENV]: c.folder.spend, VOUCH_SESSION_MAX_USD: "10" },
  signer: c.w.account, fetch: c.w.fetch, spendSetup: setupOf(c.ledger),
});
const trusted = (c) => payIfTrusted({
  resourceId: "d".repeat(64), signer: c.w.account, fetch: c.w.fetch, resource: URL_A, payee: c.w.payee, amountUsd: 0.01, maxPerTxUsd: 1,
  payerAddress: c.w.account.address,
  ...(c.rail === "svm" ? { svmSigner: c.w.svm.account, solanaRpcUrl: SOL_RPC, svmPayerAddress: c.w.svm.account.address } : {}),
  ...(c.ledger === undefined ? {} : { spendLedger: c.ledger }),
});

const TOOLS = {
  pay_if_trusted: { rails: ["evm", "svm"], call: trusted },
  safe_pay: {
    rails: ["evm"],
    call: (c) => runSafePayTool({ url: URL_A, maxUsd: 0.05 }, { env: { VOUCH_SESSION_MAX_USD: "10" }, signer: c.w.account, fetch: c.w.fetch, ...(c.ledger === undefined ? {} : { spendLedger: c.ledger }) }),
  },
  "find_and_pay without a quote": { rails: ["evm"], ledgerOnly: true, call: (c) => runFindAndPayTool({ q: Q, mode: "buy", maxUsd: 0.05 }, findDeps(c)) },
  "find_and_pay with a quote": {
    rails: ["evm"], ledgerOnly: true,
    call: async (c) => {
      const quote = await runFindAndPayTool({ q: Q, mode: "quote", maxUsd: 0.05 }, findDeps(c));
      assert.ok(quote.quote_id, JSON.stringify(quote));
      return runFindAndPayTool({ q: Q, mode: "buy", maxUsd: 0.05, quoteId: quote.quote_id }, findDeps(c));
    },
  },
};
const EXPECTED = {
  expired: { signs: 2, state: "paid" },
  used: { signs: 1, state: "paid" },
  live: { signs: 1, state: "may_have_paid" },
  broken: { signs: 1, state: "may_have_paid" },
};

for (const [name, tool] of Object.entries(TOOLS)) {
  for (const rail of tool.rails) {
    for (const kept of ["no ledger", "ledger", "ledger after a restart"]) {
      if (tool.ledgerOnly && kept === "no ledger") continue;
      for (const chain of CHAIN_STATES) {
        const want = EXPECTED[chain];
        test(`${name}, ${rail}, ${kept}, earlier payment ${chain}: ${want.signs} signature(s), ${want.state}`, async (t) => {
          resetSessionSpendForTests();
          const folder = tempFolder(t);
          const open = () => createFileSpendLedger({ dir: folder.spend, rulesPath: null });
          const c = { rail, w: earlierPaymentWorld({ rail }), folder, ledger: kept === "no ledger" ? undefined : open() };
          const first = await tool.call(c);
          assert.equal(first.payment_state, "may_have_paid", first.summary);
          assert.equal(c.w.signs, 1);
          if (kept === "ledger after a restart") {
            resetPaymentGuardForTests();
            c.ledger = open();
          }
          c.w.chain = chain;
          c.w.seller = "ok";
          const second = await tool.call(c);
          assert.deepEqual({ signs: c.w.signs, state: second.payment_state }, want, second.summary);
          if (want.signs === 2) return;
          assert.match(second.summary, chain === "used" ? /An earlier call already paid/ : /An earlier call signed a payment/);
          assert.doesNotMatch(second.summary, /No money moved|This call signed a payment/);
        });
      }
    }
  }
}

for (const quoted of [false, true]) {
  test(`find_and_pay ${quoted ? "with" : "without"} a quote: a wallet that declines is not_paid and calling again is safe`, async (t) => {
    resetSessionSpendForTests();
    const folder = tempFolder(t);
    const w = Object.assign(earlierPaymentWorld(), { seller: "ok", wallet: "decline" });
    const c = { w, folder, ledger: createFileSpendLedger({ dir: folder.spend, rulesPath: null }) };
    const quoteId = quoted ? (await runFindAndPayTool({ q: Q, mode: "quote" }, findDeps(c))).quote_id : undefined;
    const buy = () => runFindAndPayTool({ q: Q, mode: "buy", ...(quoted ? { quoteId } : {}) }, findDeps(c));
    const out = await buy();
    assert.deepEqual([out.payment_state, out.reason_codes, out.spent_usd], ["not_paid", ["wallet_did_not_sign"], 0], out.summary);
    assert.match(out.summary, /The wallet returned an error and signed nothing\. Calling again is safe\./);
    w.wallet = "sign";
    assert.deepEqual([(await buy()).payment_state, w.signs], ["paid", 1]);
  });
}

test("find_and_pay names the earlier payment that stopped a buy", async (t) => {
  resetSessionSpendForTests();
  const folder = tempFolder(t);
  const c = { w: earlierPaymentWorld(), folder, ledger: createFileSpendLedger({ dir: folder.spend, rulesPath: null }) };
  await TOOLS["find_and_pay with a quote"].call(c);
  c.w.chain = "live";
  const out = await TOOLS["find_and_pay with a quote"].call(c);
  assert.match(out.previous_payment?.nonce ?? "", /^0x[0-9a-f]{64}$/);
  assert.equal(out.spent_usd, 0);
});
