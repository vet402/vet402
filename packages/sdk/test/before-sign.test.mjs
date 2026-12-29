// vet402BeforeSign: the lookup uses the URL the caller called. No network, no money, no real wallet.
// `makeClient` and `pay` follow @x402/core 2.35.0 and @x402/fetch 2.35.0. tests/before-sign-x402-core.test.ts runs the real client.
import test from "node:test";
import assert from "node:assert/strict";
import { vet402BeforePaymentHook, vet402BeforeSign, vet402OnPaymentRequested } from "../dist/index.js";

const API = "https://vet402.com/api/v1";
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const GOOD = "https://good.seller.example/v1/forecast";
const BAD = "https://bad.seller.example/v1/forecast";
const NEW = "https://new.seller.example/v1/forecast";
const STALE = "https://stale.seller.example/v1/forecast";
const QUERY = "https://query.seller.example/v1/forecast";
const RECORDS = {
  [GOOD]: { rec: "ALLOW", codes: ["l1_delivered"], payTo: PAY_TO },
  [BAD]: { rec: "BLOCK", codes: ["l1_never_delivered"] },
  [STALE]: { rec: "WARN", codes: ["l1_stale"], payTo: PAY_TO },
  [`${QUERY}?units=metric`]: { rec: "BLOCK", codes: ["l1_paid_not_delivered"] },
};
const read = (url) => `https://vet402.com/api/badge/listing?url=${encodeURIComponent(url)}&to=record`;
const link = (target, provider = "vet402.com") => ({ reviews: { info: { providers: [{ provider, read: target }] }, schema: {} } });

function challenge(statedUrl, over = {}) {
  return {
    x402Version: 2,
    ...(statedUrl === undefined ? {} : { resource: { url: statedUrl } }),
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 60 }],
    ...over,
  };
}

/** POST /check/presign with the shape read from production on 2026-12-28. `delay` orders the answers. */
function vet402({ records = RECORDS, delay = () => 0, answer } = {}) {
  const looked = [];
  const bodies = [];
  const fetchImpl = async (input, init) => {
    assert.ok(String(input).startsWith(`${API}/check/presign`), String(input));
    const body = JSON.parse(init.body);
    looked.push(body.url);
    bodies.push(body);
    await new Promise((r) => setTimeout(r, delay(body.url)));
    if (answer) return answer(body, new URL(String(input)).searchParams.get("network"));
    if (Buffer.byteLength(init.body) > 64 * 1024) return Response.json({ error: "body_too_large" }, { status: 413 });
    if (body.challenge.accepts.length === 0 || body.challenge.accepts.length > 32) return Response.json({ error: "invalid_challenge" }, { status: 400 });
    const r = records[body.url];
    const accepts = body.challenge.accepts.map((a, index) => {
      if (typeof a.payTo !== "string") return { index, terms_match: false, reason_codes: ["evidence_unavailable"] };
      const match = !r ? null : r.payTo ? r.payTo.toLowerCase() === a.payTo.toLowerCase() : false;
      return { index, scheme: a.scheme, network: a.network, asset: a.asset, amount: a.amount, pay_to: a.payTo, terms_match: match,
        reason_codes: !r ? ["resource_uncatalogued"] : match ? [] : ["payee_mismatch"] };
    });
    return Response.json({ not_in_catalog: !r, recommendation: r?.rec ?? null, reason_codes: r?.codes ?? [], accepts });
  };
  return { fetchImpl, looked, bodies };
}

function makeClient() {
  const before = [];
  const required = [];
  const client = {
    signed: 0,
    onBeforePaymentCreation(hook) { before.push(hook); return client; },
    async createPaymentPayload(paymentRequired) {
      const ctx = { paymentRequired, selectedRequirements: paymentRequired.accepts[0] };
      for (const hook of before) {
        const r = await hook(ctx);
        if (r && "abort" in r && r.abort) throw new Error(`Payment creation aborted: ${r.reason}`);
      }
      client.signed += 1;
      return {};
    },
  };
  const http = {
    onPaymentRequired(hook) { required.push(hook); return http; },
    async handlePaymentRequired(paymentRequired, requestUrl) {
      for (const hook of required) {
        const r = await hook({ paymentRequired, requestUrl });
        if (r?.headers) return r.headers;
      }
      return null;
    },
  };
  return { client, http };
}

async function pay({ client, http }, url, paymentRequired) {
  await http.handlePaymentRequired(paymentRequired, url);
  return client.createPaymentPayload(paymentRequired).then(() => "signed", (e) => e.message);
}

async function run(url, paymentRequired, options = {}, api = vet402()) {
  const c = makeClient();
  vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: api.fetchImpl, ...options });
  const outcome = await pay(c, url, paymentRequired);
  return { outcome, signed: c.client.signed, looked: api.looked, bodies: api.bodies };
}

const REFUSE = { onUnknown: "refuse", onLookupError: "refuse" };

test("before-sign: the record of the called URL decides, with and without a record link", async () => {
  const fake = `https://vet402.com.records.example/api/badge/listing?url=${encodeURIComponent(BAD)}&to=record`;
  const userinfo = `https://vet402.com@records.example/api/badge/listing?url=${encodeURIComponent(BAD)}&to=record`;
  const cases = [
    // [name, called, 402, options, signed, looked up]
    ["good, link", GOOD, challenge(GOOD, { extensions: link(read(GOOD)) }), {}, 1, [GOOD]],
    ["good, no link", GOOD, challenge(GOOD), REFUSE, 1, [GOOD]],
    ["blocked, link", BAD, challenge(BAD, { extensions: link(read(BAD)) }), {}, 0, [BAD]],
    ["blocked, no link", BAD, challenge(BAD), {}, 0, [BAD]],
    ["blocked, link host is not vet402.com", BAD, challenge(BAD, { extensions: link(fake) }), {}, 0, [BAD]],
    ["blocked, link with userinfo", BAD, challenge(BAD, { extensions: link(userinfo) }), {}, 0, [BAD]],
    ["blocked, link to another seller", BAD, challenge(BAD, { extensions: link(read(GOOD)) }), {}, 0, [BAD]],
    ["unlisted, link host is not vet402.com", NEW, challenge(NEW, { extensions: link(fake) }), {}, 1, [NEW]],
    ["unlisted, link to another seller", NEW, challenge(NEW, { extensions: link(read(BAD)) }), {}, 1, [NEW]],
    ["unlisted, refuse", NEW, challenge(NEW), { onUnknown: "refuse" }, 0, [NEW]],
    ["WARN", STALE, challenge(STALE), REFUSE, 1, [STALE]],
    ["link names a blocked listing of the called address", QUERY, challenge(QUERY, { extensions: link(read(`${QUERY}?units=metric`)) }), {}, 0, [QUERY, `${QUERY}?units=metric`]],
    ...["https://vet402.com.records.example", "https://vet402.com@records.example", "https://u:p@vet402.com", "http://vet402.com"].map((origin) =>
      [`link from ${origin} is left out`, QUERY, challenge(QUERY, { extensions: link(read(`${QUERY}?units=metric`).replace("https://vet402.com", origin)) }), {}, 1, [QUERY]]),
    ["blocked, the 402 names another URL", BAD, challenge(NEW), {}, 0, [BAD]],
    ["blocked, the 402 names a local URL", BAD, challenge("http://localhost/x"), {}, 0, [BAD]],
    ["blocked, the 402 names no URL", BAD, challenge(undefined), {}, 0, [BAD]],
    ["blocked, the 402 names something that is not a URL", BAD, challenge("not a url"), {}, 0, [BAD]],
  ];
  for (const [name, url, required, options, signed, looked] of cases) {
    const r = await run(url, required, options);
    assert.equal(r.signed, signed, `${name}: ${r.outcome}`);
    assert.deepEqual(r.looked, looked, name);
  }
});

test("before-sign: a 402 that names another URL follows onUnknown unless its terms match the record of the called URL", async () => {
  const unmatched = () => vet402({ answer: () => Response.json({ not_in_catalog: false, recommendation: "ALLOW", reason_codes: [], accepts: [] }) });
  for (const stated of [NEW, "http://localhost/x", "not a url", "https://good.seller.example/other"]) {
    const refused = await run(GOOD, challenge(stated), { onUnknown: "refuse" }, unmatched());
    assert.equal(refused.signed, 0, stated);
    assert.match(refused.outcome, /resource_url_mismatch/);
    assert.equal((await run(GOOD, challenge(stated), {}, unmatched())).signed, 1, stated);
    assert.equal((await run(GOOD, challenge(stated), REFUSE)).signed, 1, stated);
  }
  const v1 = challenge(undefined, { x402Version: 1, accepts: [{ ...challenge(GOOD).accepts[0], resource: NEW }] });
  assert.match((await run(GOOD, v1, { onUnknown: "refuse" }, unmatched())).outcome, /resource_url_mismatch/);
  // The scheme, a query and a last slash are not another address. A 402 without a URL names none.
  for (const stated of ["http://good.seller.example/v1/forecast", `${GOOD}?city=paris`, `${GOOD}/`, undefined]) {
    assert.equal((await run(GOOD, challenge(stated), REFUSE)).signed, 1, String(stated));
  }
});

test("before-sign: when the called URL is not listed, the URL in the 402 can stop the payment and cannot allow it", async () => {
  const blocked = await run(NEW, challenge(BAD));
  assert.equal(blocked.signed, 0);
  assert.deepEqual(blocked.looked, [NEW, BAD]);
  assert.equal((await run(NEW, challenge(GOOD), { onUnknown: "refuse" })).signed, 0);
  assert.equal((await run(NEW, challenge(NEW, { extensions: link(read(NEW)) }), { onUnknown: "refuse" })).signed, 0);
});

test("before-sign: a called URL that is not looked up follows onUnknown", async () => {
  for (const url of ["http://localhost:4021/x", "http://127.0.0.1/x", "http://10.0.0.8/x", "http://[::1]/x", "https://vet402.com/x", "ftp://seller.example/x", "/relative", `https://seller.example/${"a".repeat(2100)}`]) {
    const stop = await run(url, challenge(GOOD), { onUnknown: "refuse" });
    assert.equal(stop.signed, 0, url);
    assert.match(stop.outcome, /url_not_looked_up/);
    const go = await run(url, challenge(GOOD));
    assert.equal(go.signed, 1, url);
    assert.deepEqual(go.looked, [], url);
  }
  // An http URL is looked up as its https twin, and a public IP is looked up like any host.
  assert.deepEqual((await run("http://bad.seller.example/v1/forecast", challenge(BAD))).looked, [BAD]);
  assert.equal((await run("https://203.0.113.7/x", challenge("https://203.0.113.7/x"), { onUnknown: "refuse" })).signed, 0);
});

test("before-sign: credential-like query names and the seller's URL and extensions are not sent to vet402", async () => {
  const url = `https://u:p@good.seller.example/v1/forecast?api_key=SECRET1&token=SECRET2&X-Amz-Signature=SECRET3&city=paris#SECRET4`;
  const required = challenge(url, { extensions: { note: "SECRET5" }, accepts: [{ ...challenge(GOOD).accepts[0], resource: url }] });
  const r = await run(url, required);
  assert.equal(r.looked[0], `${GOOD}?city=paris`);
  assert.doesNotMatch(JSON.stringify(r.bodies), /SECRET|u:p/);
  assert.equal(required.accepts[0].resource, url, "the 402 the client signs is not changed");
  assert.equal(required.extensions.note, "SECRET5");
});

test("before-sign: payments that run at the same time on one client keep their own URL", async () => {
  const urls = Array.from({ length: 40 }, (_, i) => [GOOD, BAD, NEW, STALE][i % 4]);
  const api = vet402({ delay: () => Math.floor(Math.random() * 8) });
  const c = makeClient();
  vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: api.fetchImpl, onUnknown: "refuse" });
  const required = urls.map((u) => challenge(u));
  // Every 402 is handed over before the first signature is asked for, in the opposite order.
  for (let i = 0; i < urls.length; i++) await c.http.handlePaymentRequired(required[i], urls[i]);
  const out = await Promise.all(urls.map((_, i) => urls.length - 1 - i).map(async (i) =>
    [urls[i], await c.client.createPaymentPayload(required[i]).then(() => "signed", (e) => e.message)]));
  for (const [url, outcome] of out) {
    if (url === GOOD || url === STALE) assert.equal(outcome, "signed", url);
    else assert.match(outcome, url === BAD ? /says BLOCK/ : /has no record/, url);
  }
  assert.equal(c.client.signed, 20);
});

test("before-sign: one 402 object that came with two URLs is not signed", async () => {
  const c = makeClient();
  const api = vet402();
  vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: api.fetchImpl });
  const shared = challenge(GOOD);
  await c.http.handlePaymentRequired(shared, BAD);
  assert.match(await pay(c, GOOD, shared), /request_url_missing/);
  const twice = challenge(GOOD);
  assert.equal(await pay(c, GOOD, twice), "signed");
  assert.equal(await pay(c, GOOD, twice), "signed");
});

test("before-sign: a 402 whose called URL was not handed over is not signed, whatever the options say", async () => {
  for (const requestUrl of [undefined, "", 42]) {
    const c = makeClient();
    const api = vet402();
    vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: api.fetchImpl, onUnknown: "allow", onLookupError: "allow" });
    assert.match(await pay(c, requestUrl, challenge(GOOD)), /request_url_missing.*2\.23\.0/);
    assert.equal(c.client.signed, 0);
    assert.deepEqual(api.looked, []);
  }
  const other = makeClient();
  const c = makeClient();
  vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: vet402().fetchImpl });
  await other.http.handlePaymentRequired(challenge(GOOD), GOOD);
  await assert.rejects(c.client.createPaymentPayload(challenge(GOOD)), /request_url_missing/);
});

test("before-sign: it returns the http client, and a wrong argument throws at setup", () => {
  const { client, http } = makeClient();
  assert.equal(vet402BeforeSign(client, http), http);
  for (const [a, b] of [[client, client], [http, client], [client, undefined], [undefined, http]]) {
    assert.throws(() => vet402BeforeSign(a, b), TypeError);
  }
});

test("before-sign: a failed read follows onLookupError, and an abort or an error in a hook signs nothing", async () => {
  const failures = [
    () => { throw new Error("offline"); },
    () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
    () => new Response("<html>"),
    () => Response.json([]),
    () => Response.json({ recommendation: null, accepts: [] }),
  ];
  for (const answer of failures) {
    assert.equal((await run(GOOD, challenge(GOOD), { onLookupError: "refuse" }, vet402({ answer }))).signed, 0, String(answer));
    assert.equal((await run(GOOD, challenge(GOOD), {}, vet402({ answer }))).signed, 1, String(answer));
  }
  const before = new AbortController();
  before.abort(new Error("caller stopped"));
  assert.deepEqual(await run(GOOD, challenge(GOOD), { signal: before.signal }).then((r) => [r.signed, r.outcome, r.looked]), [0, "caller stopped", []]);
  const during = new AbortController();
  const answer = () => { during.abort(new Error("caller stopped")); throw new Error("fetch aborted"); };
  assert.deepEqual(await run(GOOD, challenge(GOOD), { signal: during.signal }, vet402({ answer })).then((r) => [r.signed, r.outcome]), [0, "caller stopped"]);
  const c = makeClient();
  vet402BeforeSign(c.client, c.http, { apiBase: API, fetch: vet402().fetchImpl });
  c.client.onBeforePaymentCreation(async () => { throw new Error("another hook"); });
  assert.equal(await pay(c, GOOD, challenge(GOOD)), "another hook");
  assert.equal(c.client.signed, 0);
});

test("before-sign: it works next to vet402BeforePaymentHook and when it is added twice", async () => {
  for (const order of ["first", "last"]) {
    for (const [url, signed] of [[GOOD, 1], [BAD, 0]]) {
      const c = makeClient();
      const api = vet402();
      const options = { apiBase: API, fetch: api.fetchImpl };
      const add = () => c.client.onBeforePaymentCreation(vet402BeforePaymentHook(options));
      if (order === "first") add();
      vet402BeforeSign(c.client, c.http, options);
      vet402BeforeSign(c.client, c.http, options);
      if (order === "last") add();
      await pay(c, url, challenge(NEW));
      assert.equal(c.client.signed, signed, `${order} ${url}`);
    }
  }
});

test("before-sign: the accept the client selected must match vet402's record, and BLOCK reads its reason", async () => {
  const required = challenge(GOOD);
  required.accepts[0].payTo = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2";
  assert.match((await run(GOOD, required)).outcome, /payee_mismatch/);
  assert.match((await run(BAD, challenge(BAD))).outcome, /says BLOCK for this URL \(l1_never_delivered\)/);
});

test("payment hooks: a 402 without a URL that vet402 can look up follows onUnknown", async () => {
  const stated = [undefined, "", "not a url", "ftp://seller.example/x", "mcp://tool/forecast", "http://localhost/x", "http://127.0.0.1/x", "https://192.168.0.2/x", "http://seller.example/x", "https://vet402.com/x", `https://seller.example/${"a".repeat(2100)}`];
  for (const url of stated) {
    const api = vet402();
    const ctx = { paymentRequired: challenge(url), selectedRequirements: challenge(url).accepts[0] };
    const options = { apiBase: API, fetch: api.fetchImpl };
    assert.match((await vet402BeforePaymentHook({ ...options, onUnknown: "refuse" })(ctx)).reason, /url_not_looked_up/, String(url));
    assert.equal(await vet402OnPaymentRequested({ ...options, onUnknown: "refuse" })(ctx), false, String(url));
    assert.equal(await vet402BeforePaymentHook(options)(ctx), undefined, String(url));
    assert.equal(await vet402OnPaymentRequested(options)(ctx), true, String(url));
    assert.deepEqual(api.looked, [], String(url));
  }
  // presign takes no http URL and no missing URL, so onLookupError "refuse" stops those too.
  for (const [url, stops] of [["http://seller.example/x", true], [undefined, true], ["http://localhost/x", false]]) {
    const out = await vet402BeforePaymentHook({ apiBase: API, fetch: vet402().fetchImpl, onLookupError: "refuse" })({ paymentRequired: challenge(url) });
    assert.equal(out?.abort === true, stops, String(url));
  }
});

test("payment hooks: an x402 v1 402 is looked up by the URL on its accept", async () => {
  const api = vet402({ answer: () => Response.json({ recommendation: "BLOCK", reason_codes: ["l1_never_delivered"], accepts: [] }) });
  const v1 = { x402Version: 1, accepts: [{ ...challenge(BAD).accepts[0], resource: BAD }] };
  const out = await vet402BeforePaymentHook({ apiBase: API, fetch: api.fetchImpl, onUnknown: "refuse" })({ paymentRequired: v1 });
  assert.match(out.reason, /says BLOCK/);
  assert.deepEqual(api.bodies, [{ challenge: v1 }]);
});

/** The three functions on one 402. Each returns [signed, the URLs asked]. */
const THREE = {
  vet402BeforeSign: async (url, required, options, api) => (await run(url, required, options, api)).signed === 1,
  vet402BeforePaymentHook: async (_url, required, options, api) =>
    (await vet402BeforePaymentHook({ apiBase: API, fetch: api.fetchImpl, ...options })({ paymentRequired: required, selectedRequirements: required.accepts[0] })) === undefined,
  vet402OnPaymentRequested: async (_url, required, options, api) => vet402OnPaymentRequested({ apiBase: API, fetch: api.fetchImpl, ...options })({ paymentRequired: required }),
};
const deep = () => JSON.parse(`${"[".repeat(20_000)}${"]".repeat(20_000)}`);
const SHAPES = {
  "33 accepts": (r) => { r.accepts = Array.from({ length: 33 }, () => ({ ...r.accepts[0] })); },
  "an accept that is not selected has 70 KB": (r) => { r.accepts.push({ ...r.accepts[0], extra: { note: "x".repeat(70_000) } }); },
  "the selected accept has 70 KB in extra": (r) => { r.accepts[0].extra = { note: "x".repeat(70_000) }; },
  "70 KB outside the accepts": (r) => { r.error = "x".repeat(70_000); },
  "deep nesting in extra": (r) => { r.accepts[0].extra = { deep: deep() }; },
  "one term has 70 KB": (r) => { r.accepts[0].scheme = "x".repeat(70_000); },
  "deep nesting in one term": (r) => { r.accepts[0].scheme = deep(); },
};

test("payment hooks: BLOCK stops for every size and shape of the 402", async () => {
  for (const [name, pay402] of Object.entries(THREE)) {
    for (const [shape, change] of Object.entries(SHAPES)) {
      const required = challenge(BAD);
      change(required);
      assert.equal(await pay402(BAD, required, {}, vet402()), false, `${name}: ${shape}`);
    }
  }
});

test("payment hooks: a large 402 of a seller with a good record goes ahead by its terms, and terms that are too large stop", async () => {
  for (const [shape, change] of Object.entries(SHAPES)) {
    const required = challenge(GOOD);
    change(required);
    const tooLarge = shape.includes("one term");
    for (const name of ["vet402BeforeSign", "vet402BeforePaymentHook"]) {
      const api = vet402();
      assert.equal(await THREE[name](GOOD, required, {}, api), !tooLarge, `${name}: ${shape}`);
      assert.ok(api.bodies.every((b) => JSON.stringify(b).length < 64 * 1024), shape);
      if (shape === "one term has 70 KB") assert.deepEqual(api.looked, []);
    }
  }
  const required = challenge(GOOD);
  required.accepts[0].scheme = "x".repeat(70_000);
  assert.match((await run(GOOD, required)).outcome, /payment_terms_too_large/);
});

const NOT_READ = {
  400: () => Response.json({ error: "invalid_challenge" }, { status: 400 }),
  403: () => new Response("<html>", { status: 403 }),
  413: () => Response.json({ error: "body_too_large" }, { status: 413 }),
  414: () => new Response("", { status: 414 }),
  429: () => Response.json({ error: "rate_limited" }, { status: 429 }),
  500: () => new Response("", { status: 500 }),
  503: () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
  "broken JSON": () => new Response("{"),
  "timed out": () => { throw new DOMException("timed out", "TimeoutError"); },
};
const alone = (body) => JSON.stringify(body.challenge.accepts) === "[{}]";

test("payment hooks: when the terms are not read, vet402's answer for the URL alone decides, not onLookupError", async () => {
  for (const [name, pay402] of Object.entries(THREE)) {
    for (const [status, notRead] of Object.entries(NOT_READ)) {
      const at = `${name}: ${status}`;
      const seen = [];
      const terms = (recommendation) => vet402({ answer: (body, network) => {
        seen.push([alone(body), network, body.url]);
        return alone(body) ? Response.json({ recommendation, reason_codes: [], accepts: [{ terms_match: false }] }) : notRead();
      } });
      assert.equal(await pay402(BAD, challenge(BAD), {}, terms("BLOCK")), false, at);
      assert.deepEqual(seen.at(-1), [true, null, BAD], at);
      assert.equal(await pay402(GOOD, challenge(GOOD), {}, terms("ALLOW")), false, at);
      assert.equal(await pay402(NEW, challenge(NEW), {}, terms(null)), false, at);
      // vet402 does not answer at all: onLookupError.
      assert.equal(await pay402(GOOD, challenge(GOOD), {}, vet402({ answer: notRead })), true, at);
      assert.equal(await pay402(GOOD, challenge(GOOD), { onLookupError: "refuse" }, vet402({ answer: notRead })), false, at);
      // One failed read, then vet402 answers.
      let n = 0;
      const normal = vet402();
      const once = vet402({ answer: (body) => (n++ === 0 ? notRead() : normal.fetchImpl(`${API}/check/presign`, { body: JSON.stringify(body) })) });
      assert.equal(await pay402(GOOD, challenge(GOOD), REFUSE, once), true, at);
    }
  }
});

test("payment hooks: with no verdict for the chain, BLOCK of the URL on another chain stops, and any other verdict does not decide", async () => {
  const unchecked = challenge(GOOD).accepts.map((a) => ({ ...a, terms_match: false, reason_codes: ["evidence_unavailable"] }));
  const none = {
    network_unmatched: () => Response.json({ recommendation: null, network_unmatched: true, not_in_catalog: false, reason_codes: [], accepts: unchecked }),
    invalid_network: () => Response.json({ error: "invalid_network" }, { status: 400 }),
  };
  for (const name of ["vet402BeforeSign", "vet402BeforePaymentHook"]) {
    for (const [kind, here] of Object.entries(none)) {
      const api = (recommendation) => vet402({ answer: (body, network) => (network === null ? Response.json({ recommendation, reason_codes: [], accepts: [] }) : here()) });
      assert.equal(await THREE[name](GOOD, challenge(GOOD), {}, api("BLOCK")), false, `${name} ${kind}`);
      // A URL listed on other chains only has no terms to compare with. A chain vet402 does not read follows onUnknown.
      assert.equal(await THREE[name](GOOD, challenge(GOOD), {}, api("ALLOW")), kind === "invalid_network", `${name} ${kind}`);
      assert.equal(await THREE[name](GOOD, challenge(GOOD), { onUnknown: "refuse" }, api("ALLOW")), false, `${name} ${kind}`);
    }
  }
});

const BLOCK_CODES = [
  [["l0_fail"], false], [["l0_fail", "l1_delivered", "l2_conform"], false], [["l0_fail", "l1_stale", "l2_undeclared"], false],
  [["l0_fail", "l1_paid_not_delivered"], true], [["l0_fail", "l2_mismatch"], true], [["wash_dominated"], true],
  [["l0_fail", "operator_blacklist"], true], [["a_new_code"], true], [["l0_fail", "a_new_code"], true],
  [["l0_fail", 7], true], [[], true], [undefined, true], ["l0_fail", true],
];
const otherChain = (codes, here, status) => vet402({
  answer: (_body, network) => (network === null ? Response.json({ recommendation: "BLOCK", reason_codes: codes, accepts: [] }) : Response.json(here, { status })),
});

test("payment hooks: a BLOCK of another chain counts, unless l0_fail is its only BLOCK reason", async () => {
  for (const name of ["vet402BeforeSign", "vet402BeforePaymentHook"]) {
    for (const [codes, stops] of BLOCK_CODES) {
      const at = `${name} ${JSON.stringify(codes)}`;
      assert.equal(await THREE[name](GOOD, challenge(GOOD), {}, otherChain(codes, { error: "invalid_network" }, 400)), !stops, at);
      assert.equal(await THREE[name](GOOD, challenge(GOOD), { onUnknown: "refuse" }, otherChain(codes, { error: "invalid_network" }, 400)), false, at);
      // The terms were not read on the chain of the payment: nothing is signed.
      assert.equal(await THREE[name](GOOD, challenge(GOOD), {}, otherChain(codes, {}, 500)), false, at);
    }
  }
  // The MCP hook names no chain, so the record of the URL decides.
  const alone = (body) => JSON.stringify(body.challenge.accepts) === "[{}]";
  const api = vet402({ answer: (body) => (alone(body) ? Response.json({ recommendation: "BLOCK", reason_codes: ["l0_fail"] }) : Response.json({}, { status: 500 })) });
  assert.equal(await THREE.vet402OnPaymentRequested(null, challenge(GOOD), {}, api), false);
  const noChain = await vet402BeforePaymentHook({ apiBase: API, fetch: api.fetchImpl })({ paymentRequired: challenge(GOOD) });
  assert.match(noChain.reason, /says BLOCK/);
});

test("payment hooks: on a chain vet402 does not read, onLookupError decides when the URL cannot be read either", async () => {
  const api = () => vet402({ answer: (_body, network) => (network === null ? Response.json({}, { status: 503 }) : Response.json({ error: "invalid_network" }, { status: 400 })) });
  for (const name of ["vet402BeforeSign", "vet402BeforePaymentHook"]) {
    assert.equal(await THREE[name](GOOD, challenge(GOOD), {}, api()), true, name);
    assert.equal(await THREE[name](GOOD, challenge(GOOD), { onLookupError: "refuse" }, api()), false, name);
  }
});

test("payment hooks: a URL with a user name or password in the 402 follows onUnknown", async () => {
  for (const name of ["vet402BeforePaymentHook", "vet402OnPaymentRequested"]) {
    const required = challenge("https://u:p@seller.example/x");
    const api = vet402();
    assert.equal(await THREE[name](null, required, { onUnknown: "refuse" }, api), false);
    assert.equal(await THREE[name](null, required, {}, api), true);
    assert.deepEqual(api.looked, []);
  }
});
