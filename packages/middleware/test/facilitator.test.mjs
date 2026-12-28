// Unit tests for the facilitator wrapper (node:test). Run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFacilitatorGate, withVet402, toCaip2, VET402_INVALID_REASON } from "../dist/facilitator.js";

const CFG = { apiUrl: "https://vet402.test/api/v1/", apiKey: "vk_test", cacheSeconds: 0 };
const PAYTO = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const REQ = { resource: "https://seller.example/api/x", payTo: PAYTO, network: "base" };

function stub(body, { ok = true, status = 200, delayMs = 0, throwName = null } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          const e = new Error("timeout");
          e.name = "TimeoutError";
          reject(e);
        });
      });
    }
    if (throwName) {
      const e = new Error("x");
      e.name = throwName;
      throw e;
    }
    return { ok, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

function fakeFacilitator(verifyAnswer = { isValid: true, payer: "0x1" }, settleAnswer = { success: true, transaction: "0xt" }) {
  const f = {
    verifyCalls: 0,
    settleCalls: 0,
    async verify() { f.verifyCalls += 1; return verifyAnswer; },
    async settle() { f.settleCalls += 1; return settleAnswer; },
  };
  return f;
}

test("toCaip2 maps v1 names and keeps CAIP-2", () => {
  assert.equal(toCaip2("base"), "eip155:8453");
  assert.equal(toCaip2("base-sepolia"), "eip155:84532");
  assert.equal(toCaip2("eip155:8453"), "eip155:8453");
  assert.equal(toCaip2("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"), "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
  assert.equal(toCaip2("unknown-chain"), null);
  assert.equal(toCaip2(42), null);
});

test("calls GET /check with the resource URL, CAIP-2 network and Bearer key", async () => {
  const f = stub({ recommendation: "ALLOW", not_in_catalog: false, verified_pay_to_by_network: [] });
  const r = await createFacilitatorGate({ ...CFG, fetch: f }).check(REQ);
  assert.equal(r.outcome, "checked");
  assert.equal(r.recommendation, "ALLOW");
  const u = new URL(f.calls[0].url);
  assert.equal(u.origin + u.pathname, "https://vet402.test/api/v1/check");
  assert.equal(u.searchParams.get("url"), "https://seller.example/api/x");
  assert.equal(u.searchParams.get("network"), "eip155:8453");
  assert.equal(f.calls[0].init.headers.Authorization, "Bearer vk_test");
});

test("payToVerified: true on match (case-insensitive), false on mismatch, null when none on that network", async () => {
  const listed = (payTo, network = "eip155:8453") => stub({
    recommendation: "WARN", not_in_catalog: false,
    verified_pay_to_by_network: [{ network, pay_to: payTo, purchase_id: null, verified_at: "2026-12-01T00:00:00Z" }],
  });
  assert.equal((await createFacilitatorGate({ ...CFG, fetch: listed(PAYTO.toLowerCase()) }).check(REQ)).payToVerified, true);
  assert.equal((await createFacilitatorGate({ ...CFG, fetch: listed("0x" + "9".repeat(40)) }).check(REQ)).payToVerified, false);
  assert.equal((await createFacilitatorGate({ ...CFG, fetch: listed(PAYTO, "eip155:1") }).check(REQ)).payToVerified, null);
});

test("observe (default): BLOCK leaves verify and settle untouched", async () => {
  const fac = fakeFacilitator();
  const results = [];
  const w = withVet402(fac, { ...CFG, fetch: stub({ recommendation: "BLOCK" }), onResult: (r) => results.push(r) });
  assert.deepEqual(await w.verify({}, REQ), { isValid: true, payer: "0x1" });
  assert.deepEqual(await w.settle({}, REQ), { success: true, transaction: "0xt" });
  assert.equal(fac.settleCalls, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(results[0].wouldBlock, true);
});

test("enforce: BLOCK turns an accepted verify into vet402_blocked and settle does not call the facilitator", async () => {
  const fac = fakeFacilitator();
  const w = withVet402(fac, { ...CFG, mode: "enforce", fetch: stub({ recommendation: "BLOCK" }) });
  const v = await w.verify({}, REQ);
  assert.equal(v.isValid, false);
  assert.equal(v.invalidReason, VET402_INVALID_REASON);
  assert.equal(v.payer, "0x1");
  const s = await w.settle({}, REQ);
  assert.deepEqual(s, { success: false, errorReason: VET402_INVALID_REASON, transaction: "", network: "base" });
  assert.equal(fac.settleCalls, 0);
});

test("enforce: WARN passes by default; blockOn can add it", async () => {
  const fac = fakeFacilitator();
  assert.equal((await withVet402(fac, { ...CFG, mode: "enforce", fetch: stub({ recommendation: "WARN" }) }).verify({}, REQ)).isValid, true);
  assert.equal((await withVet402(fac, { ...CFG, mode: "enforce", blockOn: ["BLOCK", "WARN"], fetch: stub({ recommendation: "WARN" }) }).verify({}, REQ)).isValid, false);
});

test("enforce: a verify the facilitator already refused keeps its own reason", async () => {
  const fac = fakeFacilitator({ isValid: false, invalidReason: "insufficient_funds" });
  const v = await withVet402(fac, { ...CFG, mode: "enforce", fetch: stub({ recommendation: "BLOCK" }) }).verify({}, REQ);
  assert.equal(v.invalidReason, "insufficient_funds");
});

test("enforce + blockOnPayToMismatch refuses a payTo vet402 has not verified on that network", async () => {
  const f = stub({ recommendation: "ALLOW", verified_pay_to_by_network: [{ network: "eip155:8453", pay_to: "0x" + "9".repeat(40) }] });
  const fac = fakeFacilitator();
  assert.equal((await withVet402(fac, { ...CFG, mode: "enforce", fetch: f }).verify({}, REQ)).isValid, true);
  assert.equal((await withVet402(fac, { ...CFG, mode: "enforce", blockOnPayToMismatch: true, fetch: f }).verify({}, REQ)).isValid, false);
});

test("fail-open: timeout, network error and 5xx never refuse, even under enforce", async () => {
  for (const f of [stub({}, { delayMs: 500 }), stub({}, { throwName: "TypeError" }), stub({}, { ok: false, status: 503 })]) {
    const fac = fakeFacilitator();
    const results = [];
    const w = withVet402(fac, { ...CFG, mode: "enforce", timeoutMs: 30, fetch: f, onResult: (r) => results.push(r) });
    assert.equal((await w.verify({}, REQ)).isValid, true);
    assert.equal((await w.settle({}, REQ)).success, true);
    assert.equal(results[0].outcome, "unreadable");
    assert.equal(results[0].wouldBlock, false);
  }
});

test("timeout reason is vet402_timeout and the lookup stops near timeoutMs", async () => {
  const t0 = Date.now();
  const r = await createFacilitatorGate({ ...CFG, timeoutMs: 40, fetch: stub({}, { delayMs: 1000 }) }).check(REQ);
  assert.equal(r.reason, "vet402_timeout");
  assert.ok(Date.now() - t0 < 500);
});

test("failMode closed is an explicit opt-in that refuses unreadable answers under enforce", async () => {
  const fac = fakeFacilitator();
  const w = withVet402(fac, { ...CFG, mode: "enforce", failMode: "closed", fetch: stub({}, { ok: false, status: 500 }) });
  assert.equal((await w.verify({}, REQ)).isValid, false);
});

test("no https resource → skipped, no call to vet402, never refuses", async () => {
  const f = stub({ recommendation: "BLOCK" });
  const fac = fakeFacilitator();
  const w = withVet402(fac, { ...CFG, mode: "enforce", failMode: "closed", fetch: f });
  assert.equal((await w.verify({}, { ...REQ, resource: "http://seller.example/x" })).isValid, true);
  assert.equal(f.calls.length, 0);
});

test("not_in_catalog is reported and never refuses by default", async () => {
  const fac = fakeFacilitator();
  const results = [];
  const w = withVet402(fac, { ...CFG, mode: "enforce", fetch: stub({ recommendation: null, not_in_catalog: true }), onResult: (r) => results.push(r) });
  assert.equal((await w.verify({}, REQ)).isValid, true);
  assert.equal(results[0].reason, "not_in_catalog");
});

test("cache: verify then settle for the same requirement calls vet402 once", async () => {
  const f = stub({ recommendation: "ALLOW" });
  const w = withVet402(fakeFacilitator(), { ...CFG, cacheSeconds: 60, fetch: f });
  await w.verify({}, REQ);
  await w.settle({}, REQ);
  assert.equal(f.calls.length, 1);
});

test("an onResult that throws does not change the payment path", async () => {
  const w = withVet402(fakeFacilitator(), { ...CFG, fetch: stub({ recommendation: "ALLOW" }), onResult: () => { throw new Error("boom"); } });
  assert.equal((await w.verify({}, REQ)).isValid, true);
});

test("missing apiUrl or apiKey throws at construction, not on the payment path", () => {
  assert.throws(() => createFacilitatorGate({ apiUrl: "", apiKey: "k" }));
  assert.throws(() => createFacilitatorGate({ apiUrl: "https://x", apiKey: "" }));
});

const V2_PAYLOAD = { x402Version: 2, resource: { url: "https://seller.example/api/x" }, payload: {} };
const V2_REQ = { scheme: "exact", network: "eip155:8453", amount: "1000", payTo: PAYTO, asset: "0xusdc", maxTimeoutSeconds: 60, extra: {} };

test("x402 v2: the seller URL is read from payload.resource.url and enforce refuses BLOCK", async () => {
  const f = stub({ recommendation: "BLOCK" });
  const fac = fakeFacilitator();
  const v = await withVet402(fac, { ...CFG, mode: "enforce", fetch: f }).verify(V2_PAYLOAD, V2_REQ);
  assert.equal(v.isValid, false);
  assert.equal(f.calls.length, 1);
  assert.equal(new URL(f.calls[0].url).searchParams.get("url"), "https://seller.example/api/x");
  const s = await withVet402(fac, { ...CFG, mode: "enforce", fetch: f }).settle(V2_PAYLOAD, V2_REQ);
  assert.deepEqual(s, { success: false, errorReason: VET402_INVALID_REASON, transaction: "", network: "eip155:8453" });
});

test("observe: verify and settle return without waiting for a vet402 that never answers", async () => {
  const never = async () => new Promise(() => {});
  const w = withVet402(fakeFacilitator(), { ...CFG, fetch: never, timeoutMs: 5000 });
  const t0 = Date.now();
  assert.equal((await w.verify({}, REQ)).isValid, true);
  assert.equal((await w.settle({}, REQ)).success, true);
  assert.ok(Date.now() - t0 < 100, `took ${Date.now() - t0}ms`);
});

test("enforce: a fetch that ignores its AbortSignal is still cut at timeoutMs and fails open", async () => {
  const never = async () => new Promise(() => {});
  const w = withVet402(fakeFacilitator(), { ...CFG, mode: "enforce", fetch: never, timeoutMs: 40 });
  const t0 = Date.now();
  assert.equal((await w.verify({}, REQ)).isValid, true);
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0}ms`);
});

test("payToVerified is null (unknown), not false, when vet402's 10-recipient list is full and has no match", async () => {
  const full = Array.from({ length: 10 }, (_, i) => ({ network: "eip155:8453", pay_to: "0x" + String(i).repeat(40).slice(0, 40) }));
  const r = await createFacilitatorGate({ ...CFG, fetch: stub({ recommendation: "ALLOW", verified_pay_to_by_network: full }) }).check(REQ);
  assert.equal(r.payToVerified, null);
});

const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SPELLINGS = {
  "eip155:8453": ["base", "Base", " base ", "eip155:8453", "EIP155:8453"],
  "eip155:84532": ["base-sepolia"],
  "eip155:42220": ["celo", "CELO"],
  "eip155:137": ["polygon"],
  "eip155:8217": ["kaia"],
  "eip155:5042": ["arc"],
  "eip155:5042002": ["arc-testnet"],
  "eip155:1": ["ethereum"],
  "eip155:80002": ["polygon-amoy"],
  "eip155:43114": ["avalanche"],
  "eip155:43113": ["avalanche-fuji"],
  "eip155:42161": ["arbitrum"],
  "eip155:10": ["optimism"],
  "eip155:4217": ["tempo"],
  "eip155:56": ["bnb", "bsc"],
  [SOLANA]: ["solana", "solana-mainnet", "Solana", SOLANA],
  "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": ["solana-devnet"],
  "xrpl:0": ["xrpl", "xrpl:mainnet"],
};
const PAY_TO_ON = (network) => (network.startsWith("eip155:") ? PAYTO : `${"A".repeat(20)}b${"C".repeat(20)}`);
for (const [network, names] of Object.entries(SPELLINGS)) {
  for (const name of names) {
    test(`enforce + blockOnPayToMismatch on network ${JSON.stringify(name)}: another payTo is refused and the verified one passes`, async () => {
      const f = stub({
        recommendation: "ALLOW", not_in_catalog: false,
        verified_pay_to_by_network: [{ network, pay_to: PAY_TO_ON(network) }],
      });
      const run = async (payTo) => {
        const seen = [];
        const w = withVet402(fakeFacilitator(), { ...CFG, mode: "enforce", blockOnPayToMismatch: true, fetch: f, onResult: (r) => seen.push(r) });
        const v = await w.verify({}, { ...REQ, network: name, payTo });
        return [v.isValid, seen[0].payToVerified, seen[0].payToReason];
      };
      assert.deepEqual(await run(PAY_TO_ON(network).replace(/^(0x)?A/, "$1B")), [false, false, null]);
      assert.deepEqual(await run(PAY_TO_ON(network)), [true, true, null]);
      assert.equal(new URL(f.calls[0].url).searchParams.get("network"), network);
    });
  }
}

test("a network name that maps to no CAIP-2 is named as the reason payTo was not checked", async () => {
  const f = stub({ recommendation: "ALLOW", not_in_catalog: false, verified_pay_to_by_network: [{ network: "eip155:8453", pay_to: PAYTO }] });
  for (const network of ["foochain", "", undefined, 8453, "constructor"]) {
    const r = await createFacilitatorGate({ ...CFG, mode: "enforce", blockOnPayToMismatch: true, fetch: f }).check({ ...REQ, network });
    assert.deepEqual([r.outcome, r.payToVerified, r.payToReason, r.wouldBlock], ["checked", null, "network_unknown", false], String(network));
  }
  const known = await createFacilitatorGate({ ...CFG, fetch: f }).check({ ...REQ, network: "celo" });
  assert.deepEqual([known.payToVerified, known.payToReason], [null, null]);
});

test("no verdict for the chain of the payment: BLOCK of the same URL on another chain is the result, another verdict is not used", async () => {
  const none = { unmatched: [{ recommendation: null, network_unmatched: true }, 200], "not read": [{ error: "invalid_network" }, 400] };
  for (const [kind, [body, status]] of Object.entries(none)) {
    for (const [other, blocked] of [["BLOCK", true], ["ALLOW", false], ["WARN", false]]) {
      const calls = [];
      const fetch = async (url) => {
        const network = new URL(url).searchParams.get("network");
        calls.push(network);
        return network === null
          ? { ok: true, status: 200, json: async () => ({ recommendation: other }) }
          : { ok: status === 200, status, json: async () => body };
      };
      const f = fakeFacilitator();
      const w = withVet402(f, { ...CFG, mode: "enforce", fetch });
      assert.equal((await w.verify({}, REQ)).isValid, !blocked, `${kind} ${other}`);
      assert.equal((await w.settle({}, REQ)).success, !blocked, `${kind} ${other}`);
      assert.equal(f.settleCalls, blocked ? 0 : 1);
      assert.deepEqual([...new Set(calls)], ["eip155:8453", null]);
      const r = await createFacilitatorGate({ ...CFG, fetch }).check(REQ);
      assert.equal(r.recommendation, blocked ? "BLOCK" : null);
    }
  }
});

test("a BLOCK of another chain counts, unless l0_fail is its only BLOCK reason", async () => {
  const table = [
    [["l0_fail"], false], [["l0_fail", "l1_delivered"], false], [["l0_fail", "l1_paid_not_delivered"], true], [["l0_fail", "l2_mismatch"], true],
    [["wash_dominated"], true], [["l0_fail", "operator_blacklist"], true], [["a_new_code"], true], [["l0_fail", "a_new_code"], true], [[], true], [undefined, true],
  ];
  for (const [here, status] of [[{ recommendation: null, network_unmatched: true }, 200], [{ error: "invalid_network" }, 400]]) {
    for (const [codes, blocked] of table) {
      const fetch = async (url) => (new URL(url).searchParams.get("network") === null
        ? { ok: true, status: 200, json: async () => ({ recommendation: "BLOCK", reason_codes: codes }) }
        : { ok: status === 200, status, json: async () => here });
      const w = withVet402(fakeFacilitator(), { ...CFG, mode: "enforce", fetch });
      assert.equal((await w.verify({}, REQ)).isValid, !blocked, `${status} ${JSON.stringify(codes)}`);
    }
  }
  // On the chain of the payment itself, l0_fail is a BLOCK.
  const own = async () => ({ ok: true, status: 200, json: async () => ({ recommendation: "BLOCK", reason_codes: ["l0_fail"] }) });
  assert.equal((await withVet402(fakeFacilitator(), { ...CFG, mode: "enforce", fetch: own }).verify({}, REQ)).isValid, false);
});

test("both reads end within timeoutMs, and a second read that fails leaves the first answer", async () => {
  const slow = async (url, init) => {
    if (new URL(url).searchParams.get("network") !== null) return { ok: true, status: 200, json: async () => ({ recommendation: null, network_unmatched: true }) };
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  };
  const r = await createFacilitatorGate({ ...CFG, timeoutMs: 40, fetch: slow }).check(REQ);
  assert.equal(r.outcome, "checked");
  assert.equal(r.reason, "no_recommendation");
  assert.ok(r.latencyMs < 1000, `${r.latencyMs}`);
});
