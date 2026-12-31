import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
// find_and_pay: MCP tool over SDK quoteFindAndBuy / buyFindAndBuy.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runFindAndPayTool } from "../dist/find-and-pay-tool.js";
import { runSafePayTool } from "../dist/safe-pay-tool.js";
import { mcpSessionSpendBridge } from "../dist/session-spend-bridge.js";
import { resetSessionSpendForTests, sessionCapUsd, tryReserveSessionSpend, sessionSpentTotal } from "../dist/policy-env.js";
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
import { world, payToOf } from "../../sdk/test/_safe-pay-harness.mjs";
import { API, json } from "../../sdk/test/_safe-pay-harness.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIND_Q = "weather";

function freshHome() {
  return testMkdtemp("fap-home-");
}

function setup() {
  const home = freshHome();
  mkdirSync(join(home, "spend"), { recursive: true });
  const ledger = makeLedger(home);
  const env = {
    VOUCH_API_URL: API,
    [SPEND_TEST_HOME_ENV]: home,
    [SPEND_DIR_ENV]: ledgerDir(home),
    VOUCH_SESSION_MAX_USD: "10",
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
  return { home, env, spendSetup, spendDir: ledgerDir(home) };
}

function toolDeps(w, { env, spendSetup }) {
  return { env, signer: w.account, spendSetup, fetch: w.fetch };
}

test("premise: session bridge and safe_pay share tryReserveSessionSpend", async () => {
  resetSessionSpendForTests();
  const cap = sessionCapUsd("0.02");
  const bridge = mcpSessionSpendBridge("0.02");
  assert.equal(tryReserveSessionSpend(0.01, cap), true);
  assert.equal(bridge.tryReserve(10000n), true);
  assert.equal(bridge.tryReserve(10000n), false);
  assert.ok(sessionSpentTotal() <= 0.02 + 1e-9);
});

test("#1 buy q=paid signs once", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(out.status, "paid");
  assert.equal(w.signs.length, 1);
  assert.equal(out.payment_state, "paid");
});

test("#2 same q twice signs once total", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const d = toolDeps(w, { env, spendSetup });
  await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, d);
  await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, d);
  assert.equal(w.signs.length, 1);
});

test("#3b default mode is quote (zero signatures)", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const out = await runFindAndPayTool({ q: FIND_Q }, toolDeps(w, { env, spendSetup }));
  assert.equal(out.mode_effective, "quote");
  assert.equal(w.signs.length, 0);
  assert.equal(out.next_action, "call_find_and_pay_buy_with_quote_id");
});

test("#4 mode=quote signs 0 and returns selected", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.ok(out.selected?.amount_usd);
  assert.equal(out.next_action, "call_find_and_pay_buy_with_quote_id");
  assert.deepEqual(out.reason_codes, []);
});

test("#5 quote then buy with quote_id signs once", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const d = toolDeps(w, { env, spendSetup });
  const q = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, d);
  const b = await runFindAndPayTool({ q: FIND_Q, mode: "buy", quoteId: q.quote_id }, d);
  assert.equal(w.signs.length, 1);
  assert.ok(b.quote_bound);
});

test("#10 max_usd above env ceiling is clamped", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  env.VOUCH_MAX_PER_TX_USD = "0.5";
  const seen = [];
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const d = {
    ...toolDeps(w, { env, spendSetup }),
    loadSdk: async () => {
      const sdk = await import("@vet402/sdk");
      const origQ = sdk.quoteFindAndBuy;
      const origB = sdk.buyFindAndBuy;
      return {
        ...sdk,
        buyFindAndBuy: async (source, opts) => {
          seen.push(opts.maxUsd);
          return origB(source, opts);
        },
        quoteFindAndBuy: origQ,
      };
    },
  };
  await runFindAndPayTool({ q: FIND_Q, mode: "buy", maxUsd: 99 }, d);
  assert.deepEqual(seen, [0.5]);
});

test("#12 find empty => find_empty", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({}, { findUrls: [] });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.deepEqual(out.reason_codes, ["find_empty"]);
  assert.equal(out.next_action, "rephrase_job_or_paste_url");
});

const LEFT_OUT_NONE = { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 };
for (const [name, counts, text] of [
  ["over the cap", { over_max: 2 }, /2 sellers for this job ask above your cap/],
  ["input needed", { not_get: 1, input_required: 2, over_max: 4 }, /3 sellers for this job need input/],
  ["amount not readable", { bad_amount: 4 }, /4 sellers for this job list an amount that cannot be read/],
  ["over the cap and not readable", { bad_amount: 2, over_max: 3 }, /3 sellers for this job ask above your cap\. 2 sellers for this job list an amount/],
  ["no seller at all", {}, /No payable seller|No money moved/],
]) {
  test(`find-fit MCP left_out: ${name}`, async () => {
    const { json } = await import("../../sdk/test/_safe-pay-harness.mjs");
    for (const mode of ["quote", "buy"]) {
      resetSessionSpendForTests();
      const { env, spendSetup } = setup();
      const w = findBuyWorld({});
      const orig = w.fetch;
      const left_out = { ...LEFT_OUT_NONE, ...counts };
      w.fetch = async (input, init) =>
        String(input instanceof Request ? input.url : input).includes("/find")
          ? json(200, { call: "plain_get", alternatives: [], left_out })
          : orig(input, init);
      const out = await runFindAndPayTool({ q: FIND_Q, mode }, {
        ...toolDeps(w, { env, spendSetup }),
        loadSdk: async () => import("../../sdk/dist/index.js"),
      });
      assert.deepEqual(out.reason_codes, ["find_empty"]);
      assert.deepEqual(out.left_out, left_out);
      assert.match(out.summary, text);
      assert.equal(w.signs.length, 0);
    }
  });
}

test("C buy with spend dir off signs 0", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const envOff = { ...env, [SPEND_DIR_ENV]: "off" };
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, { ...toolDeps(w, { env: envOff, spendSetup }), env: envOff });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(out.reason_codes, ["spend_ledger_unreadable"]);
});

test("C buy with a spend directory but no ledger object: the tool itself refuses before the SDK is asked", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  let asked = 0;
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, {
    ...toolDeps(w, { env, spendSetup: { ...spendSetup, ledger: undefined } }),
    env,
    loadSdk: async () => ({ quoteFindAndBuy: async () => { asked += 1; }, buyFindAndBuy: async () => { asked += 1; } }),
  });
  assert.equal(asked, 0);
  assert.equal(w.signs.length, 0);
  assert.equal(out.payment_state, "not_paid");
  assert.deepEqual(out.reason_codes, ["spend_ledger_unreadable"]);
});

test("L session: safe_pay then find_and_pay buy respects shared cap", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  env.VOUCH_SESSION_MAX_USD = "0.015";
  const A = "https://a.example/v1/q";
  const sw = world({ [A]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(0), hash: "f".repeat(64) } });
  await runSafePayTool({ url: A, maxUsd: 0.01 }, { env, signer: sw.signer, fetch: sw.fetchImpl, spendLedger: spendSetup.ledger });
  assert.equal(sw.seen.eip3009.length, 1);
  const w = findBuyWorld({ [SELLER_B]: basicSeller(1, "10000") });
  const out = await runFindAndPayTool({ q: "other-job", mode: "buy", maxUsd: 0.01 }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.ok(out.reason_codes.includes("spend_rule_refused"));
});

test("M seller returns 200 without 402 => no_payment_required unsigned", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0), free: true } });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.equal(out.status, "no_payment_required");
});

test("stdio tools/list includes find_and_pay", async () => {
  const env = { ...process.env, VOUCH_API_URL: `${API}`, VET402_SPEND_DIR: "off", VET402_SPEND_RULES: "off" };
  delete env.VOUCH_PAYER_PRIVATE_KEY;
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  const child = spawn(process.execPath, [join(PKG, "dist/index.js")], { env, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stdin.write(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const got = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 15_000);
    child.stdout.on("data", () => {
      const byId = {};
      for (const line of out.split("\n")) {
        try { const m = JSON.parse(line); if (m.id) byId[m.id] = m.result; } catch { /* */ }
      }
      if (byId[2]) { clearTimeout(timer); resolve(byId[2]); }
    });
  }).finally(() => child.kill());
  const tool = got.tools.find((t) => t.name === "find_and_pay");
  assert.ok(tool);
  assert.doesNotMatch(tool.description, /\bwe\b|—|;/i);
});

test("B dual process same q: 10 rounds one sign total each", () => {
  const root = testMkdtemp("fap-mp-");
  const worker = join(dirname(fileURLToPath(import.meta.url)), "find-and-pay-dual-mp-worker.mjs");
  const out = spawnSync(process.execPath, [worker, root, "10"], { encoding: "utf8", timeout: 120_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
});

test("#3 restart after paid same q signs 0", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const home = env[SPEND_TEST_HOME_ENV];
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const d = toolDeps(w, { env, spendSetup });
  await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, d);
  assert.equal(w.signs.length, 1);
  const child = join(dirname(fileURLToPath(import.meta.url)), "find-and-pay-restart-child.mjs");
  const out = spawnSync(process.execPath, [child, home], { encoding: "utf8", timeout: 30_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.equal(Number(out.stdout.trim()), 0);
});

test("WARN buyer: buy signs 0 with payee_recommendation_not_allow", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000", { verdict: "WARN" }) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.deepEqual(out.reason_codes, ["l0_pass", "payee_recommendation_not_allow"]);
  assert.equal(out.next_action, "stop_or_ask_human");
});

test("BLOCK buyer: buy signs 0 with payee_recommendation_block", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000", { verdict: "BLOCK" }) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.deepEqual(out.reason_codes, ["l0_pass", "payee_recommendation_block"]);
});

test("NONE catalog: buy signs 0 with resource_uncatalogued", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000", { verdict: "NONE" }) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.ok(out.reason_codes.includes("resource_uncatalogued"));
});

test("WARN-only quote: selected null shows policy in alternatives", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000", { verdict: "WARN" }) });
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.equal(out.selected, null);
  assert.equal(out.alternatives?.[0]?.quote_status, "payee_recommendation_not_allow");
});

test("#6 quote then higher 402 => quote_exceeded", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const payTo = basicSeller(0).payTo;
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0, "10000"), payTo } }, { findUrls: [SELLER_A] });
  const d = toolDeps(w, { env, spendSetup });
  const q = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, d);
  let unpaidHits = 0;
  const orig = w.fetch;
  const { b64, USDC } = await import("../../sdk/test/_safe-pay-harness.mjs");
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits >= 2) {
        const ch = b64({
          x402Version: 2,
          accepts: [{
            scheme: "exact", network: "eip155:8453", asset: USDC, amount: "20000", payTo,
            extra: { name: "USD Coin", version: "2" },
          }],
        });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  const b = await runFindAndPayTool({ q: FIND_Q, mode: "buy", quoteId: q.quote_id }, { ...d, fetch: w.fetch });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(b.reason_codes, ["quote_exceeded"]);
  assert.equal(b.next_action, "get_a_new_quote");
});

test("#7 quote buy payTo change => quote_stale", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const payTo = basicSeller(0).payTo;
  const w = findBuyWorld({ [SELLER_A]: { ...basicSeller(0, "10000"), payTo } }, { findUrls: [SELLER_A] });
  const d = toolDeps(w, { env, spendSetup });
  const q = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, d);
  let unpaidHits = 0;
  const orig = w.fetch;
  const evil = payToOf(9);
  const { b64, USDC } = await import("../../sdk/test/_safe-pay-harness.mjs");
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const paid = headers.has("payment-signature") || headers.has("x-payment");
    if (url === SELLER_A && !paid) {
      unpaidHits += 1;
      if (unpaidHits >= 2) {
        const ch = b64({
          x402Version: 2,
          accepts: [{
            scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000", payTo: evil,
            extra: { name: "USD Coin", version: "2" },
          }],
        });
        return new Response("", { status: 402, headers: { "payment-required": ch } });
      }
    }
    return orig(input, init);
  };
  const b = await runFindAndPayTool({ q: FIND_Q, mode: "buy", quoteId: q.quote_id }, { ...d, fetch: w.fetch });
  assert.equal(w.signs.length, 0);
  assert.deepEqual(b.reason_codes, ["quote_stale"]);
});

test("D quote: seller gets one unpaid GET and zero signatures", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  let sellerGets = 0;
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const orig = w.fetch;
  w.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url === SELLER_A && !headers.has("payment-signature") && !headers.has("x-payment")) {
      sellerGets += 1;
      assert.equal(init?.method ?? "GET", "GET");
    }
    return orig(input, init);
  };
  await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 0);
  assert.equal(sellerGets, 1);
});

test("G quoted seller down at buy signs 0", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({
    [SELLER_A]: basicSeller(0),
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  const d = toolDeps(w, { env, spendSetup });
  const q = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, d);
  assert.equal(q.selected?.url, SELLER_A);
  const down = findBuyWorld({
    [SELLER_A]: { ...basicSeller(0), down: 503 },
    [SELLER_B]: basicSeller(1),
  }, { findUrls: [SELLER_A, SELLER_B] });
  down.account = w.account;
  const b = await runFindAndPayTool(
    { q: FIND_Q, mode: "buy", quoteId: q.quote_id },
    { ...d, fetch: down.fetch },
  );
  assert.equal(w.signs.length, 0, JSON.stringify(b.reason_codes));
});

test("H buy max_usd above quote caps signature micros", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0, "10000") });
  const d = toolDeps(w, { env, spendSetup });
  const q = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, d);
  await runFindAndPayTool({ q: FIND_Q, mode: "buy", quoteId: q.quote_id, maxUsd: 99 }, d);
  assert.equal(w.signs.length, 1);
  assert.equal(w.signs[0], "10000");
});

test("L reverse: find_and_pay then safe_pay hits session cap", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  env.VOUCH_SESSION_MAX_USD = "0.015";
  const w = findBuyWorld({ [SELLER_B]: basicSeller(1, "10000") });
  await runFindAndPayTool({ q: "other-job", mode: "buy", maxUsd: 0.01 }, toolDeps(w, { env, spendSetup }));
  assert.equal(w.signs.length, 1);
  const A = "https://a.example/v1/q";
  const sw = world({ [A]: { verdict: "ALLOW", amount: "10000", payTo: payToOf(0), hash: "f".repeat(64) } });
  const out = await runSafePayTool({ url: A, maxUsd: 0.01 }, { env, signer: sw.signer, fetch: sw.fetchImpl, spendLedger: spendSetup.ledger });
  assert.equal(sw.seen.eip3009.length, 0);
  assert.deepEqual(out.reason_codes, ["price_above_ceiling"]);
});

test("buy maps spend_rule from SDK when rules refuse", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) });
  const d = {
    ...toolDeps(w, { env, spendSetup }),
    loadSdk: async () => {
      const sdk = await import("@vet402/sdk");
      return {
        ...sdk,
        buyFindAndBuy: async () => ({
          status: "refused",
          finalUrl: null,
          spentUsd: 0,
          reasonCodes: ["spend_rule_refused"],
          paymentState: "not_paid",
          quoteBound: false,
          response: null,
          attempts: [],
          spend_rule: "max_per_day",
          spend_rule_cap_usd: 0.05,
        }),
        quoteFindAndBuy: sdk.quoteFindAndBuy,
      };
    },
  };
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "buy" }, d);
  assert.equal(w.signs.length, 0);
  assert.deepEqual(out.reason_codes, ["spend_rule_refused"]);
  assert.equal(out.spend_rule, "max_per_day");
  assert.equal(out.spend_rule_cap_usd, 0.05);
});

test("quote-key find_and_pay quote summary names keyless daily limit", async () => {
  resetSessionSpendForTests();
  const { env, spendSetup } = setup();
  const w = findBuyWorld({ [SELLER_A]: basicSeller(0) }, { findUrls: [SELLER_A] });
  const inner = w.fetch;
  const fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${API}/resources/`)) {
      return json(429, { error: "keyless_daily_limit", limit: 100 });
    }
    return inner(input, init);
  };
  const out = await runFindAndPayTool({ q: FIND_Q, mode: "quote" }, { ...toolDeps(w, { env, spendSetup }), fetch });
  assert.match(out.summary, /free keyless limit for today is used up/);
  assert.match(out.summary, /VET402_API_KEY/);
  assert.match(out.summary, /vet402\.com\/signup/);
});