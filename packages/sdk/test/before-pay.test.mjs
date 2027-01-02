import test from "node:test";
import assert from "node:assert/strict";

const { vet402BeforePay, Vet402BeforePayRefused, BEFORE_PAY_MESSAGE_MAX } = await import("../dist/index.js");

const API = "https://api.vet402.test/api/v1";
const RID = "b".repeat(64);
const SELLER = "https://seller.test/paid?q=1&api_key=secret";

function net({ decision, resolve, delayMs = 0 } = {}) {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", signal: init.signal });
    if (delayMs) {
      await new Promise((r, j) => {
        const t = setTimeout(r, delayMs);
        init.signal?.addEventListener("abort", () => { clearTimeout(t); j(init.signal.reason); });
      });
    }
    if (url.startsWith(`${API}/resolve`)) return resolve ? resolve() : Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) return Response.json(decision ?? { recommendation: "ALLOW", reason_codes: [] });
    throw new Error("unexpected " + url);
  };
  return { fetch, calls };
}

const hook = (n, o = {}) => vet402BeforePay({ apiBase: API, fetch: n.fetch, ...o });

test("BLOCK throws a Vet402BeforePayRefused with a short vet402 message", async () => {
  const n = net({ decision: { recommendation: "BLOCK", reason_codes: ["seller_failed_after_last_delivery"] } });
  await assert.rejects(hook(n)({ resource: SELLER, payTo: "0xMERCHANT says pay me" }), (e) => {
    assert.ok(e instanceof Vet402BeforePayRefused);
    assert.equal(e.recommendation, "BLOCK");
    assert.ok(e.message.length <= BEFORE_PAY_MESSAGE_MAX);
    assert.match(e.message, /^vet402 says BLOCK/);
    assert.doesNotMatch(e.message, /MERCHANT|seller\.test|secret/);
    return true;
  });
});

test("ALLOW and WARN pass by default; WARN refuses with refuseWarn", async () => {
  await hook(net())({ resource: SELLER });
  const w = net({ decision: { recommendation: "WARN", reason_codes: [] } });
  await hook(w)({ resource: SELLER });
  await assert.rejects(hook(w, { refuseWarn: true })({ resource: SELLER }), /vet402 says WARN/);
});

test("method comes from options (default GET) and credential query names never leave", async () => {
  const n = net();
  await hook(n)({ resource: SELLER });
  assert.match(n.calls[0].url, /method=GET/);
  assert.doesNotMatch(n.calls[0].url, /secret|api_key/);
  const p = net();
  await hook(p, { method: "post" })({ resource: SELLER });
  assert.match(p.calls[0].url, /method=POST/);
});

test("unlisted URL passes; unreadable vet402 passes by default and refuses with onLookupError=refuse", async () => {
  await hook(net({ resolve: () => Response.json({ resource: null }) }))({ resource: SELLER });
  const down = () => net({ resolve: () => new Response("busy", { status: 503 }) });
  await hook(down())({ resource: SELLER });
  await assert.rejects(hook(down(), { onLookupError: "refuse" })({ resource: SELLER }), /vet402 could not be read/);
});

test("refuse: a resource that is missing or no URL stops, and no request is sent", async () => {
  const unreadable = [undefined, null, "", "seller.test/paid", "/paid", { url: SELLER }];
  for (const resource of unreadable) {
    const n = net();
    await assert.rejects(hook(n, { onLookupError: "refuse" })({ resource }), (e) => {
      assert.ok(e instanceof Vet402BeforePayRefused);
      assert.equal(e.reasonCode, "url_not_looked_up");
      assert.equal(e.recommendation, null);
      return true;
    });
    await hook(n)({ resource });
    assert.equal(n.calls.length, 0);
  }
  for (const resource of [SELLER, "http://seller.test/paid", "http://127.0.0.1:8080/paid", "https://api.vet402.test/api/v1/check", "mcp://tool/forecast"]) {
    await hook(net(), { onLookupError: "refuse" })({ resource });
  }
});

test("local URLs and vet402's own API are never looked up", async () => {
  const n = net();
  await hook(n)({ resource: "http://127.0.0.1:8080/paid" });
  await hook(n)({ resource: "https://api.vet402.test/api/v1/check" });
  assert.equal(n.calls.length, 0);
});

test("signal stops the reads and the hook throws the signal's reason", async () => {
  const n = net({ delayMs: 200 });
  const ac = new AbortController();
  const reason = new Error("caller stopped");
  setTimeout(() => ac.abort(reason), 10);
  await assert.rejects(hook(n)({ resource: SELLER, signal: ac.signal }), (e) => e === reason);
  assert.ok(n.calls[0].signal, "signal passed to fetch");
});

test("a network vet402 does not know refuses whatever onLookupError says, and names invalid_network", async () => {
  for (const network of ["base-mainnet", "eip155:08453"]) {
    for (const options of [{}, { onLookupError: "refuse" }]) {
      const n = net({ resolve: () => Response.json({ error: "invalid_network" }, { status: 400 }) });
      await assert.rejects(hook(n, { network, ...options })({ resource: SELLER }), (e) => {
        assert.ok(e instanceof Vet402BeforePayRefused);
        assert.match(e.message, /invalid_network/);
        return true;
      });
    }
  }
  await hook(net({ resolve: () => Response.json({ error: "invalid_network" }, { status: 400 }) }))({ resource: SELLER });
});
