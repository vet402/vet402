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
  assert.equal(skipped, undefined);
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

test("apiKey adds Authorization on presign only and selected_network goes in the body", async () => {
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
  assert.equal(url.search, "");
  const sentKeyed = JSON.parse(calls[0].init.body);
  assert.equal(sentKeyed.selected_network, "eip155:42220");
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
  assert.equal(new URL(plain.calls[0].url).search, "");
});
