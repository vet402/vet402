// safe_pay (SAFE_PAY A4, 2026-12-06): the local stdio tool that calls the SDK's safePay with the wallet in
// this server's own env. Fake sellers and a fake vet402 from the SDK's harness. No network, no money.
//
// Fixed here:
//   1. No payer -> payer_not_configured, the SDK is never loaded, nothing is signed.
//   2. A SDK without safePay -> sdk_too_old, nothing is signed.
//   3. The operator ceiling bounds maxUsd. Tool input can lower it, never raise it.
//   4. The real SDK safePay runs end to end through the tool: BLOCK -> same-shape alternative is paid,
//      the receipt is signed by the caller's own signer, and the session reservation is given back.
//   5. A generated test key never appears in the tool output, and the stdio server lists safe_pay.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSafePayTool, SAFE_PAY_BODY_PREVIEW_CHARS } from "../dist/safe-pay-tool.js";
import { resetSessionSpendForTests, sessionSpentTotal } from "../dist/policy-env.js";
import { world, payToOf } from "../../sdk/test/_safe-pay-harness.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const H = "f".repeat(64);

test("SP1 no payer: refuses with payer_not_configured before the SDK is loaded", async () => {
  resetSessionSpendForTests();
  let loaded = 0;
  const out = await runSafePayTool({ url: A }, { env: {}, signer: null, loadSdk: async () => { loaded += 1; return {}; } });
  assert.equal(out.status, "refused");
  assert.deepEqual(out.reason_codes, ["payer_not_configured"]);
  assert.equal(loaded, 0);
  assert.equal(out.spent_usd, 0);
  assert.doesNotMatch(out.summary, /\bwe\b|—|;/i);
});

test("SP2 a SDK without safePay refuses with sdk_too_old and signs nothing", async () => {
  resetSessionSpendForTests();
  const w = world({});
  const out = await runSafePayTool({ url: A }, { env: {}, signer: w.signer, loadSdk: async () => ({ pay: () => {} }) });
  assert.deepEqual(out.reason_codes, ["sdk_too_old"]);
  assert.equal(w.seen.eip3009.length, 0);
  assert.equal(sessionSpentTotal(), 0);
});

test("SP-key VET402_API_KEY is passed to safePay and wins over VOUCH_API_KEY", async () => {
  resetSessionSpendForTests();
  const seen = [];
  const fakeSdk = {
    safePay: async (_url, _init, opts) => {
      seen.push(opts.apiKey);
      return { status: "refused", finalUrl: null, response: null, attempts: [], alternatives: [], spentUsd: 0, delivery: null, receipt: null, refundRequest: null, reasonCodes: [], receiptStoreError: null };
    },
  };
  const w = world({});
  await runSafePayTool({ url: A }, { env: { VET402_API_KEY: "preferred-test-key", VOUCH_API_KEY: "fallback-test-key" }, signer: w.signer, loadSdk: async () => fakeSdk });
  await runSafePayTool({ url: A }, { env: { VOUCH_API_KEY: "fallback-test-key" }, signer: w.signer, loadSdk: async () => fakeSdk });
  assert.deepEqual(seen, ["preferred-test-key", "fallback-test-key"]);
});

test("SP-key VOUCH_API_KEY is used when VET402_API_KEY is empty string", async () => {
  resetSessionSpendForTests();
  const seen = [];
  const fakeSdk = {
    safePay: async (_url, _init, opts) => {
      seen.push(opts.apiKey);
      return { status: "refused", finalUrl: null, response: null, attempts: [], alternatives: [], spentUsd: 0, delivery: null, receipt: null, refundRequest: null, reasonCodes: [], receiptStoreError: null };
    },
  };
  const w = world({});
  await runSafePayTool({ url: A }, { env: { VET402_API_KEY: "", VOUCH_API_KEY: "vouch_live_real" }, signer: w.signer, loadSdk: async () => fakeSdk });
  assert.deepEqual(seen, ["vouch_live_real"]);
});

test("SP3 the operator ceiling caps maxUsd and input can only lower it", async () => {
  resetSessionSpendForTests();
  const seen = [];
  const fakeSdk = { safePay: async (_url, _init, opts) => { seen.push(opts.maxUsd); return { status: "refused", finalUrl: null, response: null, attempts: [], alternatives: [], spentUsd: 0, delivery: null, receipt: null, refundRequest: null, reasonCodes: [], receiptStoreError: null }; } };
  const w = world({});
  await runSafePayTool({ url: A, maxUsd: 500 }, { env: { VOUCH_MAX_PER_TX_USD: "2" }, signer: w.signer, loadSdk: async () => fakeSdk });
  await runSafePayTool({ url: A, maxUsd: 0.25 }, { env: { VOUCH_MAX_PER_TX_USD: "2" }, signer: w.signer, loadSdk: async () => fakeSdk });
  await runSafePayTool({ url: A }, { env: {}, signer: w.signer, loadSdk: async () => fakeSdk });
  assert.deepEqual(seen, [2, 0.25, 1]);
  assert.equal(sessionSpentTotal(), 0, "an unsigned call gives the whole reservation back");
});

test("SP4 real SDK: BLOCK -> the same-shape alternative is paid with the caller's signer, and only what was signed stays reserved", async () => {
  resetSessionSpendForTests();
  const w = world({
    [A]: { verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: [{ url: B, hash: H }] },
    [B]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: H },
  });
  const out = await runSafePayTool({ url: A }, { env: {}, signer: w.signer, fetch: w.fetchImpl });
  assert.equal(out.status, "paid");
  assert.equal(out.paid, true);
  assert.equal(out.final_url, B);
  assert.equal(out.spent_usd, 0.01);
  assert.deepEqual(out.attempts.map((a) => [a.url, a.outcome]), [[A, "refused"], [B, "paid"]]);
  assert.deepEqual(w.seen.eip3009.map((s) => s.to), [payToOf(1)]);
  assert.equal(out.receipt.message.payer, w.signer.address);
  assert.equal(out.receipt.message.resource, B);
  assert.equal(out.response.status, 200);
  assert.equal(out.response.truncated, false);
  assert.ok(out.response.body_preview.length <= SAFE_PAY_BODY_PREVIEW_CHARS);
  // The session total is kept in floating USD by policy-env, so compare to the micro-USD.
  assert.ok(Math.abs(sessionSpentTotal() - 0.01) < 1e-9, String(sessionSpentTotal()));
});

test("SP5 a generated test key never appears in the output", async () => {
  resetSessionSpendForTests();
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
  const key = generatePrivateKey();
  const acct = privateKeyToAccount(key);
  const w = world({ [A]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(0), hash: H } });
  // A real signer from a generated key, recording the EIP-3009 calls the way the harness signer does.
  const signer = {
    address: acct.address,
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") w.seen.eip3009.push({ to: t.message.to, value: String(t.message.value) });
      return acct.signTypedData(t);
    },
  };
  const out = await runSafePayTool({ url: A }, { env: {}, signer, fetch: w.fetchImpl });
  assert.equal(out.status, "paid");
  const text = JSON.stringify(out);
  assert.ok(!text.toLowerCase().includes(key.slice(2).toLowerCase()), "the private key leaked into the output");
  assert.equal(out.receipt.message.payer, acct.address);
  assert.ok(typeof out.receipt.signature === "string");
});

test("SP6 stdio server: tools/list has safe_pay, and a call with no payer refuses without reading anything", async () => {
  const env = { ...process.env, VOUCH_API_URL: "http://127.0.0.1:9/api/v1" };
  delete env.VOUCH_PAYER_PRIVATE_KEY;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "safe_pay", arguments: { url: A } } },
  ];
  const child = spawn(process.execPath, [join(PKG, "dist/index.js")], { env, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stdin.write(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const got = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("stdio timed out")), 15_000);
    child.stdout.on("data", () => {
      const byId = {};
      for (const line of out.split("\n")) {
        try { const m = JSON.parse(line); if (m.id) byId[m.id] = m.result; } catch { /* partial line */ }
      }
      if (byId[2] && byId[3]) { clearTimeout(timer); resolve(byId); }
    });
  }).finally(() => child.kill());
  const tool = got[2].tools.find((t) => t.name === "safe_pay");
  assert.ok(tool, "safe_pay is not listed");
  assert.doesNotMatch(tool.description, /\bwe\b|\bour\b|—|;|\bcall (me|us)\b/i);
  const body = JSON.parse(got[3].content[0].text);
  assert.deepEqual(body.reason_codes, ["payer_not_configured"]);
});

test("SP7 SDK 0.10.10 through the tool: the original down (503) -> the same-shape alternative is paid with the original query", async () => {
  resetSessionSpendForTests();
  const orig = `${A}?address=0xabc`;
  const w = world({
    [A]: { verdict: "WARN", amount: "10000", payTo: payToOf(0), hash: H, down: 503, alternatives: [{ url: B, hash: H }] },
    [B]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(1), hash: H },
  });
  const out = await runSafePayTool({ url: orig }, { env: {}, signer: w.signer, fetch: w.fetchImpl });
  assert.equal(out.status, "paid");
  assert.equal(out.final_url, `${B}?address=0xabc`);
  assert.deepEqual(out.attempts.map((a) => [a.url, a.outcome, a.signed]), [[orig, "refused", false], [`${B}?address=0xabc`, "paid", true]]);
  assert.deepEqual(w.seen.paidRequests, [`${B}?address=0xabc`]);
  assert.equal(w.seen.eip3009.length, 1);
  assert.ok(Math.abs(sessionSpentTotal() - 0.01) < 1e-9, String(sessionSpentTotal()));
});
