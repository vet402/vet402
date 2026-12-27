// What the payment tools and check_resource_decision send to vet402, and what they say when vet402 answers with a limit word.
import "../../sdk/test/_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readSellerOffer } from "../dist/approval-request.js";
import { runFindAndPayTool } from "../dist/find-and-pay-tool.js";
import { payIfTrusted, refusedOnlyByCeiling } from "../dist/pay-if-trusted.js";
import { resetSessionSpendForTests } from "../dist/policy-env.js";
import { runSafePayTool } from "../dist/safe-pay-tool.js";
import { SPEND_DIR_ENV, SPEND_TEST_HOME_ENV } from "../dist/spend-ledger-env.js";
import { createFileSpendLedger } from "../../sdk/dist/file-spend-ledger.js";
import { BASE, earlierPaymentWorld, SOL_RPC, SOLANA, tempFolder, URL_A } from "../../sdk/test/_earlier-payment-world.mjs";
import { callMcpTool } from "./helpers/call-mcp-tool.mjs";

const RID = "d".repeat(64);
const NEXT = [/https:\/\/vet402\.com\/signup/, /00:00 UTC/];

const TOOLS = {
  safe_pay: (w) => runSafePayTool({ url: URL_A, maxUsd: 0.05 }, { env: {}, signer: w.account, fetch: w.fetch }),
  find_and_pay: (w, folder) => {
    const ledger = createFileSpendLedger({ dir: folder.spend, rulesPath: null });
    return runFindAndPayTool({ q: "weather", mode: "buy", maxUsd: 0.05 }, {
      env: { [SPEND_TEST_HOME_ENV]: folder.dir, [SPEND_DIR_ENV]: folder.spend }, signer: w.account, fetch: w.fetch,
      spendSetup: {
        ledger, rulesActive: false, spendDirOffBlocksPay: false, sdkTooOldForRules: false, spendRulesEnvInvalid: false,
        spendDirEnvInvalid: false, rulesSeenBlocksPay: false, spendLedgerPeekUnreadable: false, spendLedgerPeekPayUnreadableNotice: false,
      },
    });
  },
  pay_if_trusted: (w) => trusted(w),
};
const trusted = (w, over = {}) => payIfTrusted({
  resourceId: RID, signer: w.account, fetch: w.fetch, resource: URL_A, payee: w.payee, amountUsd: 0.01, maxPerTxUsd: 1, ...over,
});

for (const [name, call] of Object.entries(TOOLS)) {
  for (const status of [402, 429]) {
    test(`${name}: ${status} keyless_daily_limit is named with what to do next, and nothing is signed`, async (t) => {
      resetSessionSpendForTests();
      const w = Object.assign(earlierPaymentWorld(), { seller: "ok", limit: { on: "decision", status, error: "keyless_daily_limit" } });
      const out = await call(w, tempFolder(t));
      assert.ok((out.reason_codes ?? out.refuse_reasons).includes("keyless_daily_limit"), JSON.stringify(out));
      for (const step of NEXT) assert.match(out.summary, step);
      assert.deepEqual([out.payment_state, w.signs], ["not_paid", 0]);
    });
  }
}

/** One vet402 on this machine. `answer(url)` gives `[status, body]`. */
async function checkTool(t, args, answer) {
  const seen = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    seen.push(url);
    const [status, body] = answer(url);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const { payload } = await callMcpTool("check_resource_decision", args, { VOUCH_API_URL: `http://127.0.0.1:${server.address().port}/api/v1` });
  return { payload, seen };
}
const LISTED = [200, { query: { kind: "url", value: URL_A }, resource: { resource_id: RID, canonical_url: URL_A, method: "GET", endpoint_id: "e" } }];
const decided = (recommendation, more = {}) => [200, { recommendation, reason_codes: [], facts: {}, evidence: [], rules_version: "t", degraded: false, ...more }];

test("check_resource_decision: keyless_daily_limit is named with what to do next", async (t) => {
  const { payload } = await checkTool(t, { url: URL_A }, (u) => (u.pathname.endsWith("/resolve") ? LISTED : [402, { error: "keyless_daily_limit" }]));
  assert.deepEqual([payload.decision, payload.refuse_reasons], ["REFUSE", ["lookup_failed", "keyless_daily_limit"]]);
  for (const step of NEXT) assert.match(payload.summary, step);
});

test("check_resource_decision reads the listing on the network it is given, and names it", async (t) => {
  const answer = (u) => (u.pathname.endsWith("/resolve") ? LISTED : decided(u.searchParams.get("network") === SOLANA ? "BLOCK" : "ALLOW"));
  const solana = await checkTool(t, { url: URL_A, network: SOLANA }, answer);
  assert.deepEqual([solana.payload.decision, solana.payload.decision_network], ["REFUSE", SOLANA]);
  assert.deepEqual(solana.seen.map((u) => u.searchParams.get("network")), [SOLANA, SOLANA]);
  const unnamed = await checkTool(t, { url: URL_A }, answer);
  assert.deepEqual([unnamed.payload.decision, unnamed.payload.decision_network], ["ALLOW_PAY", null]);
  assert.deepEqual(unnamed.seen.map((u) => u.searchParams.has("network")), [false, false]);
});

test("check_resource_decision: a URL with no listing on that network is refused by name", async (t) => {
  const { payload } = await checkTool(t, { url: URL_A, network: "solana" }, (u) =>
    u.pathname.endsWith("/resolve") ? LISTED : decided(null, { network_unmatched: true }));
  assert.deepEqual([payload.decision, payload.refuse_reasons, payload.decision_network], ["REFUSE", ["network_unmatched"], "solana"]);
});

test("check_resource_decision: a network name vet402 does not know is an input to fix", async (t) => {
  const { payload } = await checkTool(t, { url: URL_A, network: "foo" }, () => [400, { error: "invalid_network" }]);
  assert.deepEqual([payload.decision, payload.refuse_reasons], ["REFUSE", ["invalid_input"]]);
  assert.match(payload.summary, /network must be/);
});

for (const [rail, network] of [["evm", BASE], ["svm", SOLANA]]) {
  test(`pay_if_trusted reads vet402 on the network of the payee (${rail})`, async () => {
    const w = Object.assign(earlierPaymentWorld({ rail }), { seller: "ok" });
    const over = rail === "svm" ? { svmSigner: w.svm.account, solanaRpcUrl: SOL_RPC } : {};
    const out = await trusted(w, over);
    assert.deepEqual([out.decision, out.decision_network, w.signs], ["PAID", network, 1], out.summary);
    const named = w.api.filter((c) => /\/(resolve|resources)/.test(c.url)).map((c) => new URL(c.url).searchParams.get("network"));
    assert.deepEqual([...new Set(named)], [network]);
  });
}

test("pay_if_trusted stops at its first read when only the Solana listing is blocked", async () => {
  const w = Object.assign(earlierPaymentWorld({ rail: "svm" }), { seller: "ok", verdicts: { [SOLANA]: "BLOCK", "": "ALLOW" } });
  const out = await trusted(w, { svmSigner: w.svm.account, solanaRpcUrl: SOL_RPC });
  assert.deepEqual([out.decision, out.measurement.recommendation, w.signs], ["REFUSE", "BLOCK", 0]);
});

test("pay_if_trusted signs nothing for a URL that vet402 lists only on another network", async () => {
  for (const over of [{}, { requireVet402Allow: false, minL1Deliveries: 1 }]) {
    const w = Object.assign(earlierPaymentWorld(), { seller: "ok" });
    const fetch = async (input, init) => {
      const response = await w.fetch(input, init);
      if (!String(input?.url ?? input).includes("/decision")) return response;
      return Response.json({ ...(await response.json()), recommendation: null, network_unmatched: true });
    };
    const out = await trusted(w, { fetch, ...over });
    assert.deepEqual([out.decision, out.payment_state, w.signs], ["REFUSE", "not_paid", 0]);
    assert.ok(out.refuse_reasons.includes("network_unmatched"), JSON.stringify(out.refuse_reasons));
    assert.match(out.summary, /another network/);
  }
});

test("pay_if_trusted without a payee names no network", async () => {
  const w = earlierPaymentWorld();
  const out = await trusted(w, { payee: undefined });
  assert.equal(out.decision_network, null);
  assert.ok(w.api.every((c) => !new URL(c.url).searchParams.has("network")));
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const offer = (over = {}) => ({ scheme: "exact", network: BASE, amount: "60000", asset: USDC, payTo: `0x${"cc".repeat(20)}`, ...over });
const readOffer = (accepts, over = {}) => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts }) } });
  };
  return readSellerOffer({ url: URL_A, method: "GET", payee: `0x${"CC".repeat(20)}`, ceilingUsd: 0.05, fetch, ...over }).then((accept) => ({ accept, calls }));
};

test("the offer read for an approval link is one unpaid request, and only the payee's own offer above the ceiling counts", async () => {
  const good = await readOffer([offer({ payTo: `0x${"ee".repeat(20)}` }), offer()]);
  assert.deepEqual(good.accept, { network: BASE, amount: "60000", payTo: `0x${"cc".repeat(20)}`, asset: USDC });
  assert.equal(good.calls.length, 1);
  assert.deepEqual([...new Headers(good.calls[0].init.headers).keys()].filter((k) => /payment|authorization/.test(k)), []);
  for (const over of [{ amount: "50000" }, { amount: "1e9" }, { amount: undefined }, { network: SOLANA }, { asset: `0x${"11".repeat(20)}` }, { payTo: `0x${"ee".repeat(20)}` }, { scheme: "upto" }]) {
    assert.equal((await readOffer([offer(over)])).accept, undefined, JSON.stringify(over));
  }
  assert.equal((await readOffer([offer()], { fetch: async () => { throw new TypeError("down"); } })).accept, undefined);
  assert.equal((await readOffer([offer()], { fetch: async () => Response.json({}) })).accept, undefined);
});

test("the offer read for an approval link does not follow a redirect", async () => {
  const seen = [];
  await readOffer([offer()], { fetch: async (url, init) => { seen.push([url, init.redirect]); return new Response(null, { status: 302, headers: { location: `${URL_A}/next` } }); } });
  assert.deepEqual(seen, [[URL_A, "manual"]]);
});

test("the offer read for an approval link asks only a URL that could be paid", async () => {
  for (const [url, calls] of [
    ["https://seller.test/a", 1], ["http://localhost:9/a", 1], ["http://127.0.0.1:9/a", 1], ["http://[::1]:9/a", 1], ["https://127.0.0.1:9/a", 1],
    ["http://seller.test/a", 0], ["http://10.0.0.5/a", 0], ["https://10.0.0.5/a", 0], ["https://printer.local/a", 0], ["http://127.0.0.1.seller.test/a", 0],
    ["ftp://localhost/a", 0], ["file:///etc/hosts", 0], ["not a url", 0],
  ]) {
    assert.equal((await readOffer([offer()], { url })).calls.length, calls, url);
  }
});

test("a refusal by the ceiling asks the seller's price only when vet402 says ALLOW", async () => {
  for (const [recommendation, asks] of [["ALLOW", true], ["WARN", false], ["BLOCK", false]]) {
    const w = Object.assign(earlierPaymentWorld({ verdict: recommendation }), { seller: "ok" });
    const out = await trusted(w, { amountUsd: 2, maxPerTxUsd: 1 });
    // The verdict decides, also when the ceiling is the only word in the reasons.
    const onlyCeiling = { ...out, refuse_reasons: ["price_above_ceiling"], measurement: { ...out.measurement, caller_policy: { reason_codes: ["price_above_ceiling"] } } };
    assert.equal(out.measurement.recommendation, recommendation);
    assert.equal(refusedOnlyByCeiling(onlyCeiling), asks, recommendation);
  }
});
