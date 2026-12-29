// vet402BeforePaymentHook / vet402OnPaymentRequested. No network. The SDK must load without @x402/core.
import test from "node:test";
import assert from "node:assert/strict";

const API = "https://api.vet402.test/api/v1";
const SELLER = "https://seller.example/v1/search";
const PAY_TO = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2";

function challenge(payTo = PAY_TO) {
  return {
    x402Version: 2,
    resource: { url: SELLER, method: "POST" },
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo }],
  };
}

function presign(body, status = 200) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    if (typeof body === "function") return body(input, init);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, calls };
}

async function hooks() {
  const mod = await import("../dist/index.js");
  assert.equal(typeof mod.vet402BeforePaymentHook, "function");
  assert.equal(typeof mod.vet402OnPaymentRequested, "function");
  return mod;
}

test("the sdk module loads the hook without importing @x402/core", async () => {
  const mod = await hooks();
  assert.equal(mod.vet402BeforePaymentHook.length >= 0, true);
  const src = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../dist/before-payment.js", import.meta.url), "utf8"));
  assert.equal(src.includes("@x402/core"), false);
  assert.equal(src.includes("@x402/fetch"), false);
  assert.equal(src.includes("@x402/mcp"), false);
});

test("BLOCK and a terms mismatch abort before signing; WARN and a match do not", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const blocked = presign({ recommendation: "BLOCK", reason_codes: ["seller_failed_after_last_delivery"], not_in_catalog: false, accepts: [] });
  const blockHook = vet402BeforePaymentHook({ apiBase: API, fetch: blocked.fetchImpl, onUnknown: "refuse", onLookupError: "allow" });
  const block = await blockHook({ paymentRequired: challenge(), selectedRequirements: { payTo: PAY_TO } });
  assert.equal(block.abort, true);
  assert.match(block.reason, /BLOCK/);
  assert.doesNotMatch(block.reason, /seller\.example|aaaaaaaa/);
  assert.equal(blocked.calls.length, 1);
  assert.equal(new URL(blocked.calls[0].url).pathname, "/api/v1/check/presign");
  const sent = JSON.parse(blocked.calls[0].init.body);
  assert.equal(sent.url, SELLER);
  assert.equal(sent.challenge.resource.url, SELLER);

  const mismatch = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, terms_match: false, reason_codes: ["payee_mismatch"] }],
  });
  const missed = await vet402BeforePaymentHook({ apiBase: API, fetch: mismatch.fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO.toUpperCase() },
  });
  assert.equal(missed.abort, true);
  assert.match(missed.reason, /payee_mismatch/);
  assert.doesNotMatch(missed.reason, /seller\.example/);

  const ok = presign({
    recommendation: "WARN",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, terms_match: true, reason_codes: [] }],
  });
  const passed = await vet402BeforePaymentHook({ apiBase: API, fetch: ok.fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(passed, undefined);
});

test("onUnknown and onLookupError follow the caller, and a local URL is not looked up", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const unknown = () => presign({ recommendation: null, not_in_catalog: true, reason_codes: ["resource_uncatalogued"], accepts: [{ pay_to: PAY_TO, terms_match: null, reason_codes: ["resource_uncatalogued"] }] });
  const refused = unknown();
  const stop = await vet402BeforePaymentHook({ apiBase: API, fetch: refused.fetchImpl, onUnknown: "refuse" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(stop.abort, true);
  const allowed = unknown();
  const go = await vet402BeforePaymentHook({ apiBase: API, fetch: allowed.fetchImpl, onUnknown: "allow" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(go, undefined);

  const down = presign({ error: "temporarily_unavailable" }, 503);
  const open = await vet402BeforePaymentHook({ apiBase: API, fetch: down.fetchImpl, onLookupError: "allow" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(open, undefined);
  const closed = presign({ error: "temporarily_unavailable" }, 503);
  const shut = await vet402BeforePaymentHook({ apiBase: API, fetch: closed.fetchImpl, onLookupError: "refuse" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(shut.abort, true);

  const local = presign({ recommendation: "BLOCK" });
  const skipped = await vet402BeforePaymentHook({ apiBase: API, fetch: local.fetchImpl, onUnknown: "refuse" })({
    paymentRequired: { ...challenge(), resource: { url: "http://127.0.0.1/pay" } },
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(skipped.abort, true);
  assert.match(skipped.reason, /url_not_looked_up/);
  const passed = await vet402BeforePaymentHook({ apiBase: API, fetch: local.fetchImpl })({
    paymentRequired: { ...challenge(), resource: { url: "http://127.0.0.1/pay" } },
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(passed, undefined);
  assert.equal(local.calls.length, 0);
});

test("a caller abort rejects the hook and is not treated as an unreadable vet402", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const ac = new AbortController();
  const fetchImpl = async (_input, init) => {
    ac.abort(new Error("caller stopped"));
    throw init.signal.reason;
  };
  await assert.rejects(
    vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl, signal: ac.signal, onLookupError: "allow" })({
      paymentRequired: challenge(),
      selectedRequirements: { payTo: PAY_TO },
    }),
    (error) => error.message === "caller stopped",
  );
});

test("audit 10: mcp onPaymentRequested is true only when every accept matches", async () => {
  const { vet402OnPaymentRequested, vet402BeforePaymentHook } = await hooks();
  const blocked = presign({ recommendation: "BLOCK", reason_codes: ["block"], not_in_catalog: false, accepts: [] });
  const denied = await vet402OnPaymentRequested({ apiBase: API, fetch: blocked.fetchImpl })({
    toolName: "search",
    arguments: {},
    paymentRequired: challenge(),
  });
  assert.equal(denied, false);

  const bad = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: OTHER, terms_match: false, reason_codes: ["payee_mismatch"] }],
  });
  const no = await vet402OnPaymentRequested({ apiBase: API, fetch: bad.fetchImpl })({
    paymentRequired: challenge(OTHER),
  });
  assert.equal(no, false);

  const mixed = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: OTHER, terms_match: false, reason_codes: ["payee_mismatch"] },
      { pay_to: PAY_TO, terms_match: true, reason_codes: [] },
    ],
  });
  const mixedAnswer = await vet402OnPaymentRequested({ apiBase: API, fetch: mixed.fetchImpl })({
    paymentRequired: challenge(),
  });
  assert.equal(mixedAnswer, false);

  const partial = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: OTHER, terms_match: null, reason_codes: ["resource_uncatalogued"] },
      { pay_to: PAY_TO, terms_match: true, reason_codes: [] },
    ],
  });
  const partialAnswer = await vet402OnPaymentRequested({ apiBase: API, fetch: partial.fetchImpl })({
    paymentRequired: challenge(),
  });
  assert.equal(partialAnswer, false);

  const all = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: OTHER, terms_match: true, reason_codes: [] },
      { pay_to: PAY_TO, terms_match: true, reason_codes: [] },
    ],
  });
  const yes = await vet402OnPaymentRequested({ apiBase: API, fetch: all.fetchImpl })({
    paymentRequired: challenge(),
  });
  assert.equal(yes, true);

  const unknown = presign({
    recommendation: null,
    not_in_catalog: true,
    reason_codes: ["resource_uncatalogued"],
    accepts: [{ pay_to: PAY_TO, terms_match: null, reason_codes: ["resource_uncatalogued"] }],
  });
  const allowed = await vet402OnPaymentRequested({ apiBase: API, fetch: unknown.fetchImpl, onUnknown: "allow" })({
    paymentRequired: challenge(),
  });
  assert.equal(allowed, true);

  const selected = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: OTHER, terms_match: false, reason_codes: ["payee_mismatch"] },
      { pay_to: PAY_TO, terms_match: true, reason_codes: [] },
    ],
  });
  const picked = await vet402BeforePaymentHook({ apiBase: API, fetch: selected.fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(picked, undefined);
});

test("apiKey does not follow presign redirects with Authorization", async () => {
  const distSrc = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../dist/before-payment.js", import.meta.url), "utf8"),
  );
  assert.match(distSrc, /redirect:\s*"manual"/);
  const { vet402BeforePaymentHook } = await hooks();
  const location = `${API}/collect`;
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url === `${API}/check/presign`) {
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.Authorization, "Bearer vouch_live_testkey");
      return new Response(null, { status: 302, headers: { location } });
    }
    assert.fail(`unexpected fetch to ${url}`);
  };
  const refused = await vet402BeforePaymentHook({
    apiBase: API,
    apiKey: "vouch_live_testkey",
    fetch: fetchImpl,
    onLookupError: "refuse",
  })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(refused.abort, true);

  const { fetchImpl: plainPresign, calls: plainCalls } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, terms_match: true, reason_codes: [] }],
  });
  await vet402BeforePaymentHook({ apiBase: API, fetch: plainPresign })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(plainCalls[0].init.redirect, undefined);
  assert.equal(plainCalls.length, 1);
});

test("apiKey adds Authorization on presign only and network goes in the presign query", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const { fetchImpl, calls } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, terms_match: true, reason_codes: [] }],
  });
  await vet402BeforePaymentHook({
    apiBase: API,
    apiKey: "vouch_live_testkey",
    fetch: fetchImpl,
  })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO, network: "eip155:42220" },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, "Bearer vouch_live_testkey");
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/api/v1/check/presign");
  assert.equal(url.searchParams.get("network"), "eip155:42220");
  const sentKeyed = JSON.parse(calls[0].init.body);
  assert.equal(sentKeyed.selected_network, undefined);
  assert.doesNotMatch(calls[0].init.body, /testkey/);

  const plain = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, terms_match: true, reason_codes: [] }],
  });
  await vet402BeforePaymentHook({ apiBase: API, fetch: plain.fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO, network: "eip155:42220" },
  });
  assert.equal(plain.calls[0].init.headers.Authorization, undefined);
  assert.deepEqual(
    Object.keys(plain.calls[0].init.headers).sort(),
    Object.keys(calls[0].init.headers)
      .filter((k) => k !== "Authorization")
      .sort(),
  );
  const sentPlain = JSON.parse(plain.calls[0].init.body);
  assert.equal(sentPlain.selected_network, undefined);
  assert.equal(new URL(plain.calls[0].url).searchParams.get("network"), "eip155:42220");
});

const BASE_NET = "eip155:8453";
const CELO_NET = "eip155:42220";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_CELO = "0xceba9300f2b948710d2653dd7b07f33a8b32118c";
const USDT_CELO = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const SOL_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_WALLET = "7EqQdEUN76nKq43nvy3Cpxejf5Qm7Ef3qrKnio6Dq9mM";
const SOL_WALLET_CASE_ONLY = "7EqQdEUN76nKq43nvy3Cpxejf5Qm7Ef3qrKnio6Dq9mm";

function multiChallenge(accepts) {
  return { x402Version: 2, resource: { url: SELLER, method: "POST" }, accepts };
}

function selectedAccept(partial) {
  return { scheme: "exact", ...partial };
}

test("hook-option: Celo is checked when Base and Celo share payTo and Celo matches", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: BASE_NET, scheme: "exact", asset: USDC_BASE, amount: "10000", terms_match: false, reason_codes: ["payee_mismatch"] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out, undefined);
});

test("hook-option: Base aborts when only Celo matches vet402", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: BASE_NET, terms_match: false, reason_codes: ["payee_mismatch"] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, terms_match: true, reason_codes: [] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: BASE_NET, asset: USDC_BASE, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
});

test("hook-option: Celo aborts when only Base matches vet402", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, terms_match: false, reason_codes: ["payee_mismatch"] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
});

test("hook-option: USDC passes and USDT aborts on the same Celo payTo", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDT_CELO, payTo: PAY_TO },
  ]);
  const body = {
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDT_CELO, amount: "10000", terms_match: false, reason_codes: ["price_unverified"] },
    ],
  };
  const usdc = presign(body);
  assert.equal(
    await vet402BeforePaymentHook({ apiBase: API, fetch: usdc.fetchImpl })({
      paymentRequired: challengeBody,
      selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
    }),
    undefined,
  );
  const usdt = presign(body);
  const blocked = await vet402BeforePaymentHook({ apiBase: API, fetch: usdt.fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDT_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(blocked?.abort, true);
  assert.match(blocked.reason, /price_unverified/);
});

test("hook-option: a higher amount aborts when the lower amount matches", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "20000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "20000", terms_match: false, reason_codes: ["price_above_declared"] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "20000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
});

test("hook-option: duplicate accepts abort when any duplicate is false", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const accept = { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO };
  const challengeBody = multiChallenge([accept, accept]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 0, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] },
      { index: 1, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: false, reason_codes: ["payee_mismatch"] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
});

test("hook-option: EVM payTo ignores case and Solana payTo does not", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const evm = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ index: 0, pay_to: PAY_TO.toLowerCase(), network: BASE_NET, terms_match: true, reason_codes: [] }],
  });
  assert.equal(
    await vet402BeforePaymentHook({ apiBase: API, fetch: evm.fetchImpl })({
      paymentRequired: challenge(),
      selectedRequirements: { payTo: PAY_TO.toUpperCase() },
    }),
    undefined,
  );

  const solNet = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const solChallenge = multiChallenge([
    { scheme: "exact", network: solNet, amount: "10000", asset: SOL_MINT, payTo: SOL_WALLET },
  ]);
  const sol = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{
      index: 0,
      pay_to: SOL_WALLET,
      network: solNet,
      scheme: "exact",
      asset: SOL_MINT,
      amount: "10000",
      terms_match: true,
      reason_codes: [],
    }],
  });
  const solOut = await vet402BeforePaymentHook({ apiBase: API, fetch: sol.fetchImpl })({
    paymentRequired: solChallenge,
    selectedRequirements: selectedAccept({
      network: solNet,
      asset: SOL_MINT,
      amount: "10000",
      payTo: SOL_WALLET_CASE_ONLY,
    }),
  });
  assert.equal(solOut?.abort, true);
  assert.match(solOut.reason, /selected_option_not_checked/);
});

test("hook-option: v1 base and maxAmountRequired normalize like the SDK", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = {
    x402Version: 1,
    resource: SELLER,
    accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "10000", asset: USDC_BASE, payTo: PAY_TO }],
  };
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, network: BASE_NET, scheme: "exact", asset: USDC_BASE, amount: "10000", terms_match: true, reason_codes: [] }],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: { scheme: "exact", network: "base", maxAmountRequired: "10000", asset: USDC_BASE, payTo: PAY_TO },
  });
  assert.equal(out, undefined);
});

test("hook-option: payTo-only stops on split terms and passes when all rows match", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const split = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] },
      { pay_to: PAY_TO, network: CELO_NET, terms_match: false, reason_codes: ["payee_mismatch"] },
    ],
  });
  assert.equal(
    (
      await vet402BeforePaymentHook({ apiBase: API, fetch: split.fetchImpl })({
        paymentRequired: challengeBody,
        selectedRequirements: { payTo: PAY_TO },
      })
    )?.abort,
    true,
  );

  const allTrue = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] },
      { pay_to: PAY_TO, network: CELO_NET, terms_match: true, reason_codes: [] },
    ],
  });
  assert.equal(
    await vet402BeforePaymentHook({ apiBase: API, fetch: allTrue.fetchImpl })({
      paymentRequired: challengeBody,
      selectedRequirements: { payTo: PAY_TO },
    }),
    undefined,
  );
});

test("hook-option: a choice missing from the 402 stops when vet402 decided other rows", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] }],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
  assert.match(out.reason, /selected_option_not_checked/);
});

test("hook-option: uncatalogued rows stay on onUnknown", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const unknown = presign({
    recommendation: null,
    not_in_catalog: true,
    reason_codes: ["resource_uncatalogued"],
    accepts: [{ pay_to: PAY_TO, terms_match: null, reason_codes: ["resource_uncatalogued"] }],
  });
  const allowed = await vet402BeforePaymentHook({ apiBase: API, fetch: unknown.fetchImpl, onUnknown: "allow" })({
    paymentRequired: challenge(),
    selectedRequirements: selectedAccept({ network: BASE_NET, asset: USDC_BASE, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(allowed, undefined);
  const refused = presign({
    recommendation: null,
    not_in_catalog: true,
    reason_codes: ["resource_uncatalogued"],
    accepts: [{ pay_to: PAY_TO, terms_match: null, reason_codes: ["resource_uncatalogued"] }],
  });
  const stop = await vet402BeforePaymentHook({ apiBase: API, fetch: refused.fetchImpl, onUnknown: "refuse" })({
    paymentRequired: challenge(),
    selectedRequirements: selectedAccept({ network: BASE_NET, asset: USDC_BASE, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(stop?.abort, true);
});

test("hook-option: presign rows without index still match by fields", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { pay_to: PAY_TO, network: BASE_NET, scheme: "exact", asset: USDC_BASE, amount: "10000", terms_match: false, reason_codes: ["payee_mismatch"] },
      { pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] },
    ],
  });
  assert.equal(
    await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
      paymentRequired: challengeBody,
      selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
    }),
    undefined,
  );
});

test("hook-option: network separates two accepts that share payTo, asset and amount", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const sharedAsset = USDC_BASE;
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: sharedAsset, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ index: 0, pay_to: PAY_TO, network: BASE_NET, scheme: "exact", asset: sharedAsset, amount: "10000", terms_match: true, reason_codes: [] }],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: sharedAsset, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
  assert.match(out.reason, /selected_option_not_checked/);
});

test("hook-option: amount separates two accepts on the same chain", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "20000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [{ index: 0, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: true, reason_codes: [] }],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "20000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
  assert.match(out.reason, /selected_option_not_checked/);
});

test("hook-option: a wrong presign index falls back to fields and mismatched rows stop", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const challengeBody = multiChallenge([
    { scheme: "exact", network: BASE_NET, amount: "10000", asset: USDC_BASE, payTo: PAY_TO },
    { scheme: "exact", network: CELO_NET, amount: "10000", asset: USDC_CELO, payTo: PAY_TO },
  ]);
  const { fetchImpl } = presign({
    recommendation: "ALLOW",
    not_in_catalog: false,
    accepts: [
      { index: 1, pay_to: PAY_TO, network: CELO_NET, scheme: "exact", asset: USDC_CELO, amount: "10000", terms_match: false, reason_codes: ["payee_mismatch"] },
      { index: 0, pay_to: PAY_TO, network: BASE_NET, scheme: "exact", asset: USDC_BASE, amount: "10000", terms_match: true, reason_codes: [] },
    ],
  });
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challengeBody,
    selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
  });
  assert.equal(out?.abort, true);
});

function optionAnswer(accepts, extra = {}) {
  return presign({ recommendation: "ALLOW", not_in_catalog: false, accepts, ...extra }).fetchImpl;
}

test("hook-option: a choice named by some fields is compared on every field it names", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const usdc = { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: "10000", pay_to: PAY_TO, terms_match: true, reason_codes: [] };
  const other = { ...usdc, asset: USDC_BASE, terms_match: false, reason_codes: ["price_unverified"] };
  const ask = (accepts, selectedRequirements) =>
    vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(accepts) })({ paymentRequired: challenge(), selectedRequirements });
  assert.equal(await ask([usdc, other], { payTo: PAY_TO, asset: USDC_CELO }), undefined);
  assert.match((await ask([usdc], { payTo: PAY_TO, network: CELO_NET, asset: USDC_BASE, amount: "20000" })).reason, /selected_option_not_checked/);
  assert.match((await ask([usdc], { payTo: PAY_TO, amount: "20000" })).reason, /selected_option_not_checked/);
  assert.match((await ask([usdc], { payTo: PAY_TO, scheme: "upto" })).reason, /selected_option_not_checked/);
});

test("hook-option: maxAmountRequired alone picks the row at the named amount", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const rows = [
    { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: "10000", pay_to: PAY_TO, terms_match: true, reason_codes: [] },
    { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: "20000", pay_to: PAY_TO, terms_match: false, reason_codes: ["price_above_declared"] },
  ];
  assert.equal(
    await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(rows) })({
      paymentRequired: challenge(),
      selectedRequirements: { scheme: "exact", network: CELO_NET, asset: USDC_CELO, maxAmountRequired: "10000", payTo: PAY_TO },
    }),
    undefined,
  );
  const blocked = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(rows) })({
    paymentRequired: challenge(),
    selectedRequirements: { scheme: "exact", network: CELO_NET, asset: USDC_CELO, maxAmountRequired: "20000", payTo: PAY_TO },
  });
  assert.equal(blocked?.abort, true);
  assert.match(blocked.reason, /price_above_declared|terms_mismatch/);
});

test("hook-option: an undecided choice follows onUnknown even when other rows were decided", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const rows = [
    { scheme: "exact", network: BASE_NET, asset: USDC_BASE, amount: "10000", pay_to: PAY_TO, terms_match: false, reason_codes: ["payee_mismatch"] },
    { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: "10000", pay_to: PAY_TO, terms_match: null, reason_codes: [] },
  ];
  const ask = (onUnknown) =>
    vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(rows), onUnknown })({
      paymentRequired: challenge(),
      selectedRequirements: selectedAccept({ network: CELO_NET, asset: USDC_CELO, amount: "10000", payTo: PAY_TO }),
    });
  assert.equal(await ask("allow"), undefined);
  assert.match((await ask("refuse")).reason, /selected_option_not_checked/);
});

test("hook-option: a choice that is not an object does not throw and is not passed", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const row = { scheme: "exact", network: BASE_NET, asset: USDC_BASE, amount: "10000", pay_to: PAY_TO, terms_match: true, reason_codes: [] };
  for (const selectedRequirements of [1, [], {}, "x"]) {
    const out = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer([row]) })({ paymentRequired: challenge(), selectedRequirements });
    assert.match(out.reason, /selected_option_not_checked/);
  }
});

test("hook-option: a numeric amount field does not match a string row", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const row = { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: "10000", pay_to: PAY_TO, terms_match: true, reason_codes: [] };
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer([row]) })({
    paymentRequired: challenge(),
    selectedRequirements: { scheme: "exact", network: CELO_NET, asset: USDC_CELO, amount: 20000, payTo: PAY_TO },
  });
  assert.match(out.reason, /selected_option_not_checked/);
});

test("hook-option: payTo-only refuses when true and null share the payTo on refuse", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const rows = [
    { pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] },
    { pay_to: PAY_TO, network: CELO_NET, terms_match: null, reason_codes: [] },
  ];
  const stop = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(rows), onUnknown: "refuse" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(stop?.abort, true);
  const go = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer(rows), onUnknown: "allow" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(go, undefined);
});

const SOL_NET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

test("hook-option: presign ?network= changes the verdict between Base and Solana", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const fetchImpl = async (input) => {
    const network = new URL(String(input)).searchParams.get("network");
    const body =
      network === SOL_NET
        ? { recommendation: "BLOCK", not_in_catalog: false, reason_codes: ["block"], accepts: [{ pay_to: PAY_TO, terms_match: false, reason_codes: ["block"] }] }
      : { recommendation: "ALLOW", not_in_catalog: false, accepts: [{ pay_to: PAY_TO, network: BASE_NET, terms_match: true, reason_codes: [] }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const baseOk = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO, network: BASE_NET },
  });
  assert.equal(baseOk, undefined);
  const solStop = await vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO, network: SOL_NET },
  });
  assert.equal(solStop?.abort, true);
});

test("hook-option: a chain vet402 does not read follows onUnknown, other 400s follow onLookupError", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const run = (error, options) =>
    vet402BeforePaymentHook({
      apiBase: API,
      // vet402 answers invalid_network only to a read that names a network.
      fetch: async (url) =>
        error === "invalid_network" && new URL(url).searchParams.get("network") === null
          ? Response.json({ recommendation: "ALLOW", reason_codes: [], accepts: [] })
          : new Response(JSON.stringify({ error }), { status: 400, headers: { "content-type": "application/json" } }),
      ...options,
    })({ paymentRequired: challenge(), selectedRequirements: { payTo: PAY_TO, network: "eip155:999999" } });
  const refused = await run("invalid_network", { onUnknown: "refuse", onLookupError: "allow" });
  assert.equal(refused?.abort, true);
  assert.match(refused.reason, /invalid_network/);
  assert.equal(await run("invalid_network", { onUnknown: "allow", onLookupError: "refuse" }), undefined);
  assert.equal(await run("bad_request", { onUnknown: "refuse", onLookupError: "allow" }), undefined);
  assert.equal((await run("bad_request", { onUnknown: "allow", onLookupError: "refuse" }))?.abort, true);
});

test("hook-option: network_unmatched follows onUnknown like an uncatalogued URL", async () => {
  const { vet402BeforePaymentHook } = await hooks();
  const body = { recommendation: null, network_unmatched: true, not_in_catalog: false, reason_codes: ["network_unmatched"], accepts: [] };
  const refused = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer([], body), onUnknown: "refuse" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(refused?.abort, true);
  assert.match(refused.reason, /network_unmatched/);
  const allowed = await vet402BeforePaymentHook({ apiBase: API, fetch: optionAnswer([], body), onUnknown: "allow" })({
    paymentRequired: challenge(),
    selectedRequirements: { payTo: PAY_TO },
  });
  assert.equal(allowed, undefined);
});
