// An error around a payment. If the wallet had already signed, the money may be gone: the tool says so and the
// amount stays counted. If the wallet signed nothing, it says that. The SDK itself is replaced by one that throws.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { allowDecisionBody } from "./helpers/decision.mjs";

const fakeSdk = `export const payOrRefuse = async (i) => {
  const signer = i.account ?? i.svm.account;
  if (globalThis.__sdk === "journal") throw new Error("payment_journal_unwritable: EACCES");
  if (globalThis.__sdk === "input") throw new Error("invalid_url: bad");
  await (i.account ? signer.signTypedData({ primaryType: "TransferWithAuthorization", domain: {}, types: {}, message: { value: "10000" } }) : signer.signTransaction({}));
  throw new Error("boom after " + signer.address);
};`;
register(`data:text/javascript,${encodeURIComponent(
  `export async function resolve(s, c, next) { return s === "@vet402/sdk" ? { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(fakeSdk)}`)}, shortCircuit: true } : next(s, c); }`,
)}`);
const { payIfTrusted } = await import("../dist/pay-if-trusted.js");
const { runSafePayTool } = await import("../dist/safe-pay-tool.js");
const { sessionSpentTotal } = await import("../dist/policy-env.js");
const { watchSignatures } = await import("../dist/signature-watch.js");

const signs = { address: "0xDB62BD202914609830fA656F87996b91be3Aa673", signTypedData: async () => "0xsig" };
const declines = { ...signs, signTypedData: async () => { throw new Error("rejected"); } };
const PAYEE = "0x2222222222222222222222222222222222222222";

let n = 0;
const trusted = (over = {}) => {
  n += 1;
  const id = String(n).padStart(64, "0");
  const accept = { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYEE, amount: "10000" };
  return payIfTrusted({
    resourceId: id, signer: signs, resource: `https://s.example/${n}`, payee: PAYEE, amountUsd: 0.01,
    fetch: async (url) => ({
      ok: true, status: 200, headers: new Map(),
      json: async () => (String(url).includes("/decision") ? allowDecisionBody(accept) : { resource: { resource_id: id } }),
    }),
    ...over,
  });
};

test("pay_if_trusted: an error after the signature comes back as FAILED and may_have_paid, never as an exception", async () => {
  const r = await trusted();
  assert.deepEqual([r.decision, r.signed, r.payment_state, r.refuse_reasons], ["FAILED", true, "may_have_paid", ["after_payment_error"]]);
  assert.match(r.summary, /not known yet whether it went through/);
  assert.doesNotMatch(JSON.stringify(r), /boom/);
  const svm = await trusted({
    payee: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", solanaRpcUrl: "https://rpc.example",
    svmSigner: { address: "x", signTransaction: async (t) => t },
  });
  assert.deepEqual([svm.decision, svm.payment_state], ["FAILED", "may_have_paid"]);
});

test("pay_if_trusted: a wallet that declines, and a record that cannot be written, are not_paid. Bad input still throws", async () => {
  const no = await trusted({ signer: declines });
  assert.deepEqual([no.decision, no.signed, no.payment_state, no.refuse_reasons], ["REFUSE", false, "not_paid", ["wallet_did_not_sign"]]);
  globalThis.__sdk = "journal";
  const j = await trusted();
  assert.deepEqual([j.payment_state, j.refuse_reasons], ["not_paid", ["payment_journal_unwritable"]]);
  assert.match(j.summary, /VET402_PAYMENT_JOURNAL/);
  globalThis.__sdk = "input";
  await assert.rejects(trusted(), /invalid_url/);
  delete globalThis.__sdk;
});

test("safe_pay: an error after the signature is may_have_paid, and what was signed stays counted", async () => {
  const env = { VOUCH_SESSION_MAX_USD: "10" };
  const throwing = (signer, value) => runSafePayTool({ url: "https://s.example/a", maxUsd: 0.5 }, {
    env, signer,
    loadSdk: async () => ({
      safePay: async (_u, _i, o) => {
        await o.account.signTypedData({ primaryType: "TransferWithAuthorization", message: { value } });
        throw new Error("boom");
      },
    }),
  });
  const before = sessionSpentTotal();
  const r = await throwing(signs, "10000");
  assert.deepEqual([r.status, r.payment_state, r.paid, r.spent_usd, r.reason_codes], ["failed", "may_have_paid", false, 0.01, ["after_payment_error"]]);
  assert.ok(Math.abs(sessionSpentTotal() - before - 0.01) < 1e-9);
  assert.equal((await throwing(signs, "not a number")).spent_usd, 0.5, "an amount that cannot be read counts as the whole limit");
  const kept = sessionSpentTotal();
  const no = await throwing(declines, "10000");
  assert.deepEqual([no.payment_state, no.spent_usd, no.reason_codes], ["not_paid", 0, ["wallet_did_not_sign"]]);
  const j = await runSafePayTool({ url: "https://s.example/a", maxUsd: 0.5 }, {
    env, signer: signs, loadSdk: async () => ({ safePay: async () => { throw new Error("payment_journal_unwritable: EACCES"); } }),
  });
  assert.deepEqual([j.payment_state, j.spent_usd, j.reason_codes], ["not_paid", 0, ["payment_journal_unwritable"]]);
  assert.match(j.summary, /VET402_PAYMENT_JOURNAL/);
  assert.ok(Math.abs(sessionSpentTotal() - kept) < 1e-9);
});

test("safe_pay hands the SDK its size and time limits, and counts what the wallet signed when the SDK reports less", async () => {
  let seen;
  const r = await runSafePayTool({ url: "https://s.example/a", maxUsd: 0.5 }, {
    env: { VOUCH_SESSION_MAX_USD: "10" }, signer: signs,
    loadSdk: async () => ({
      safePay: async (_u, _i, o) => {
        seen = o;
        await o.account.signTypedData({ primaryType: "TransferWithAuthorization", message: { value: "20000" } });
        return { status: "failed", finalUrl: null, response: null, attempts: [{ signed: true }], alternatives: [], spentUsd: 0, delivery: null, receipt: null, refundRequest: null, reasonCodes: [], receiptStoreError: null, paymentState: "may_have_paid" };
      },
    }),
  });
  assert.deepEqual([seen.maxResponseBytes, seen.responseBodyTimeoutMs], [100 * 1024 * 1024, 120_000]);
  assert.equal(r.spent_usd, 0.02);
});

test("the wallet is not read until a payment asks for it, and a receipt signature is not a payment", async () => {
  const touched = [];
  const spy = new Proxy(signs, { get: (t, k) => (touched.push(k), Reflect.get(t, k)) });
  const watch = watchSignatures();
  const account = watch.evm(spy);
  assert.deepEqual(touched, []);
  await account.signTypedData({ primaryType: "DeliveryReceipt", message: {} });
  assert.deepEqual([watch.asked(), watch.signed(), watch.signedUsd()], [false, false, 0]);
});
