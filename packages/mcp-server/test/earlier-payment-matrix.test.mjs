// What a second call of each payment tool does about an earlier payment whose result was unclear, for every chain and
// every place the record can live. The table: signatures made in total, and what the tool says happened to the money.
import "../../sdk/test/_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  payerAddress: c.w.account.address, ...(c.repeat ? { allowRepeatPayment: true } : {}),
  ...(c.rail === "svm" ? { svmSigner: c.w.svm.account, solanaRpcUrl: SOL_RPC, svmPayerAddress: c.w.svm.account.address } : {}),
  ...(c.ledger === undefined ? {} : { spendLedger: c.ledger }),
});

const TOOLS = {
  pay_if_trusted: { rails: ["evm", "svm"], call: trusted },
  safe_pay: {
    rails: ["evm"],
    call: (c) => runSafePayTool({ url: URL_A, maxUsd: 0.05, ...(c.repeat ? { allowRepeatPayment: true } : {}) }, { env: { VOUCH_SESSION_MAX_USD: "10" }, signer: c.w.account, fetch: c.w.fetch, ...(c.ledger === undefined ? {} : { spendLedger: c.ledger }) }),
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
  test(`find_and_pay ${quoted ? "with" : "without"} a quote: a wallet that declines is not_paid, and the next call can pay`, async (t) => {
    resetSessionSpendForTests();
    const folder = tempFolder(t);
    const w = Object.assign(earlierPaymentWorld(), { seller: "ok", wallet: "decline" });
    const c = { w, folder, ledger: createFileSpendLedger({ dir: folder.spend, rulesPath: null }) };
    const quoteId = quoted ? (await runFindAndPayTool({ q: Q, mode: "quote" }, findDeps(c))).quote_id : undefined;
    const buy = () => runFindAndPayTool({ q: Q, mode: "buy", ...(quoted ? { quoteId } : {}) }, findDeps(c));
    const out = await buy();
    assert.deepEqual([out.payment_state, out.reason_codes, out.spent_usd], ["not_paid", ["wallet_did_not_sign"], 0], out.summary);
    assert.match(out.summary, /The wallet returned an error, so no signature reached this SDK\. If your signer can submit on its own, check the chain before calling again\./);
    w.wallet = "sign";
    assert.deepEqual([(await buy()).payment_state, w.signs], ["paid", 1]);
  });
}

// --- A call that stops before the payment step ---

const EARLY_TOOLS = {
  pay_if_trusted: TOOLS.pay_if_trusted,
  safe_pay: TOOLS.safe_pay,
  "find_and_pay by job": { rails: ["evm"], call: (c) => runFindAndPayTool({ q: Q, mode: "buy", maxUsd: 0.05 }, findDeps(c)) },
};
const EARLY_STATE = { expired: "not_paid", used: "paid", live: "may_have_paid", broken: "may_have_paid" };
const openLedger = (folder) => createFileSpendLedger({ dir: folder.spend, rulesPath: null });

async function unclear(t, tool, rail) {
  resetSessionSpendForTests();
  resetPaymentGuardForTests();
  const folder = tempFolder(t);
  const c = { rail, w: earlierPaymentWorld({ rail }), folder, ledger: openLedger(folder) };
  assert.equal((await tool.call(c)).payment_state, "may_have_paid");
  resetPaymentGuardForTests();
  c.ledger = openLedger(folder);
  return c;
}

for (const [name, tool] of Object.entries(EARLY_TOOLS)) {
  for (const rail of tool.rails) {
    for (const stop of ["sellerDown", "decisionDown"]) {
      for (const chain of CHAIN_STATES) {
        test(`${name}, ${rail}, ${stop}, earlier payment ${chain} after a restart: ${EARLY_STATE[chain]}`, async (t) => {
          const c = await unclear(t, tool, rail);
          Object.assign(c.w, { chain, [stop]: true });
          const out = await tool.call(c);
          assert.deepEqual({ signs: c.w.signs, state: out.payment_state }, { signs: 1, state: EARLY_STATE[chain] }, out.summary);
          if (chain === "expired") return;
          assert.match(out.summary, chain === "used" ? /An earlier call already paid/ : /An earlier call signed a payment/);
          assert.doesNotMatch(out.summary, /No money moved|This call signed a payment/);
          if (out.next_action !== undefined) assert.equal(out.next_action, "stop_or_ask_human");
        });
      }
    }
    test(`${name}, ${rail}: a stop with a ledger that cannot be read is may_have_paid and names the ledger`, async (t) => {
      const c = await unclear(t, tool, rail);
      writeFileSync(join(c.folder.spend, "ledger-v1.json"), "{");
      c.w.sellerDown = true;
      const out = await tool.call(c);
      assert.deepEqual([c.w.signs, out.payment_state], [1, "may_have_paid"], out.summary);
      assert.match(out.summary, /The spend ledger could not be read, so it is not known whether an earlier payment was made\./);
      assert.ok([...(out.refuse_reasons ?? []), ...(out.reason_codes ?? [])].includes("spend_ledger_unreadable"));
    });
  }
}

// The same stop, for a call that asks to buy again.
for (const name of ["pay_if_trusted", "safe_pay"]) {
  const tool = TOOLS[name];
  for (const rail of tool.rails) {
    for (const stop of ["sellerDown", "decisionDown"]) {
      for (const chain of [...CHAIN_STATES, "settled"]) {
        const want = chain === "settled" ? "paid" : EARLY_STATE[chain];
        test(`${name}, ${rail}, ${stop}, allow_repeat_payment, earlier payment ${chain} after a restart: ${want}`, async (t) => {
          const c = await unclear(t, tool, rail);
          if (chain === "settled") {
            const path = join(c.folder.spend, "ledger-v1.json");
            const file = JSON.parse(readFileSync(path, "utf8"));
            for (const row of file.rows) Object.assign(row, { state: "settled", delivered: false });
            writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
          }
          Object.assign(c.w, { chain: chain === "settled" ? "used" : chain, [stop]: true });
          c.repeat = true;
          const out = await tool.call(c);
          assert.deepEqual({ signs: c.w.signs, state: out.payment_state }, { signs: 1, state: want }, out.summary);
          if (want !== "not_paid") assert.doesNotMatch(out.summary, /No money moved/);
        });
      }
    }
    test(`${name}, ${rail}: allow_repeat_payment buys again after a payment that went through`, async (t) => {
      const c = await unclear(t, tool, rail);
      Object.assign(c.w, { chain: "used", seller: "ok" });
      c.repeat = true;
      const out = await tool.call(c);
      assert.deepEqual([c.w.signs, out.payment_state], [2, "paid"], out.summary);
    });
  }
}

test("pay_if_trusted: a Solana payment that stays unclear names the way out, and a new spend folder frees the request", async (t) => {
  const c = await unclear(t, TOOLS.pay_if_trusted, "svm");
  Object.assign(c.w, { chain: "expired", seller: "ok" });
  c.w.sol.older = false;
  const held = await trusted(c);
  assert.deepEqual([held.payment_state, c.w.signs], ["may_have_paid", 1], held.summary);
  assert.match(held.summary, /ask the owner to check the wallet on the chain and to read "A payment that stays unclear" in the @vet402\/mcp-server README/);
  resetPaymentGuardForTests();
  c.ledger = openLedger(tempFolder(t));
  const next = await trusted(c);
  assert.deepEqual([next.payment_state, c.w.signs], ["paid", 2], next.summary);
});

test("a tool without a wallet still finds a payment for its URL on the spend ledger", async (t) => {
  for (const [first, call] of [
    ["pay_if_trusted", (c) => payIfTrusted({ resourceId: "d".repeat(64), signer: { address: `0x${"0".repeat(40)}`, signTypedData: () => assert.fail("no wallet") }, fetch: c.w.fetch, resource: URL_A, spendLedger: c.ledger })],
    ["safe_pay", (c) => runSafePayTool({ url: URL_A, maxUsd: 0.05 }, { env: { VOUCH_SESSION_MAX_USD: "10" }, signer: null, fetch: c.w.fetch, spendLedger: c.ledger })],
    ["pay_if_trusted", (c) => runFindAndPayTool({ url: URL_A, mode: "buy", maxUsd: 0.05 }, { ...findDeps(c), signer: null })],
  ]) {
    const c = await unclear(t, TOOLS[first], "evm");
    c.w.chain = "used";
    const out = await call(c);
    assert.deepEqual([out.payment_state, c.w.signs], ["paid", 1], `${first}: ${out.summary}`);
  }
});

test("a quote that cannot be used asks for a person when an earlier payment for the job may still settle", async (t) => {
  const c = await unclear(t, EARLY_TOOLS["find_and_pay by job"], "evm");
  c.w.chain = "live";
  const out = await runFindAndPayTool({ q: Q, mode: "buy", maxUsd: 0.05, quoteId: "00000000-0000-4000-8000-000000000000" }, findDeps(c));
  assert.deepEqual([out.payment_state, out.next_action, c.w.signs], ["may_have_paid", "stop_or_ask_human", 1], out.summary);
});

test("pay_if_trusted: a Solana payment that the RPC no longer lists is not signed again", async (t) => {
  const c = await unclear(t, TOOLS.pay_if_trusted, "svm");
  Object.assign(c.w, { chain: "used", seller: "ok" });
  Object.assign(c.w.sol, { landed: false, older: false, first: 90 });
  const out = await trusted(c);
  assert.deepEqual([out.payment_state, c.w.signs], ["may_have_paid", 1], out.summary);
});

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
