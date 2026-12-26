// A call that stops before it signs must not say "not paid" while an earlier payment for the same request went through
// or may still go through. Every way to buy with the SDK and the three framework tools, times every early stop, times
// what is known about the earlier payment. The MCP tools have the same table in agent-payments-mcp-1223.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";
import { vet402TmpDir } from "./_vet402-tmp.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const load = (path: string): Promise<Any> => import(resolve("packages", path));
const tmp = (name: string) => vet402TmpDir(name);

/** Ways to be stopped before the wallet is asked. Each one is a change to what the network answers. */
const STOPS: Record<string, (url: URL, real: () => Promise<Response>) => Promise<Response>> = {
  "vet402 cannot be reached": async (url, real) => {
    if (url.hostname === "vet402.com") throw new TypeError("fetch failed");
    return real();
  },
  "vet402 answers 503": async (url, real) => (url.hostname === "vet402.com" ? new Response("no", { status: 503 }) : real()),
  "BLOCK": async (url, real) => {
    const res = await real();
    if (!url.pathname.endsWith("/decision") && !url.pathname.includes("/payees/")) return res;
    return Response.json({ ...((await res.json()) as object), recommendation: "BLOCK" });
  },
  "no record": async (url, real) =>
    url.pathname.endsWith("/decision") || url.pathname.includes("/payees/") ? Response.json({ error: "not_found", host_known: true }, { status: 404 }) : real(),
  "the seller cannot be reached": async (url, real) => {
    if (url.origin === SELLER) throw new TypeError("fetch failed");
    return real();
  },
  "the seller answers 500": async (url, real) => (url.origin === SELLER ? new Response("no", { status: 500 }) : real()),
};

function setup() {
  const w: Any = createOfficialWorld();
  const net: Any = { stop: null, w };
  net.fetch = async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    return net.stop === null ? w.fetch(input, init) : STOPS[net.stop]!(url, () => w.fetch(input, init));
  };
  return net;
}

type Seen = { state: string; codes: string; signed: boolean };
type Buy = (net: Any, path: string, over: Any) => Promise<Seen>;
const seen = (r: Any): Seen => ({ state: r.paymentState, codes: JSON.stringify(r), signed: r.signed === true });
const caught = async (run: () => Promise<unknown>): Promise<Seen> => {
  try {
    await run();
    return { state: "paid", codes: "", signed: true };
  } catch (e) {
    assert.ok((e as Any).result, String(e));
    return seen((e as Any).result);
  }
};
const common = (net: Any, over: Any) => ({ account: net.w.buyer, fetch: net.fetch, chainCheckMs: 0, requestTimeoutMs: 2_000, ...over });

const buyers: Record<string, Buy> = {
  pay: async (net, path, over) => seen(await (await load("sdk/dist/index.js")).pay(SELLER + path, undefined, { maxUsd: 0.05, ...common(net, over) })),
  payOrRefuse: async (net, path, over) =>
    seen(await (await load("sdk/dist/index.js")).payOrRefuse({ resource: SELLER + path, payee: net.w.payTo, amountUsd: 0.05, ...common(net, over) })),
  payChecked: async (net, path, over) =>
    seen(await (await load("sdk/dist/pay-checked.js")).payChecked({
      url: SELLER + path, amountUsd: 0.05, rules: { maxPerTxUsd: 1 }, store: join(tmp("pc"), "d.jsonl"), ...common(net, over),
    })),
  safePay: async (net, path, over) => seen(await (await load("sdk/dist/index.js")).safePay(SELLER + path, undefined, { maxUsd: 0.05, ...common(net, over) })),
  vet402Fetch: async (net, path, over) => {
    const buy = (await load("sdk/dist/index.js")).createVet402Fetch({ maxUsd: 0.05, ...common(net, over) });
    return caught(() => buy(SELLER + path));
  },
  wrapFetchWithSafePay: async (net, path, over) => {
    const buy = (await load("sdk/dist/index.js")).wrapFetchWithSafePay(net.fetch, net.w.buyer, { maxUsd: 0.05, ...common(net, over) });
    return caught(() => buy(SELLER + path));
  },
  langchain: async (net, path, over) => {
    const tool = (await load("langchain/dist/index.js")).vet402PayTool({ allowedHosts: ["seller.example"], maxUsd: 0.05, ...common(net, over) });
    return seen(JSON.parse(await tool.invoke({ url: SELLER + path })));
  },
  "ai-sdk": async (net, path, over) => {
    const tool = (await load("ai-sdk/dist/index.js")).vet402PayTool({ allowedHosts: ["seller.example"], maxUsd: 0.05, ...common(net, over) });
    return seen(await tool.execute({ url: SELLER + path }, {}));
  },
  agentkit: async (net, path, over) => {
    const provider = (await load("agentkit/dist/index.js")).vet402ActionProvider({ allowedHosts: ["seller.example"], maxUsd: 0.05, ...common(net, over) });
    const action = provider.getActions({}).find((a: Any) => a.name === "Vet402ActionProvider_vet402_pay");
    return seen(JSON.parse(await action.invoke({ url: SELLER + path })));
  },
};
const skipOf = (name: string) =>
  ["langchain", "ai-sdk", "agentkit"].includes(name) && !existsSync(resolve("packages", name, "node_modules/@vet402/sdk")) ? `packages/${name} is not installed` : false;
const restart = async () => (await load("sdk/dist/payment-guard.js")).resetPaymentGuardForTests();

for (const [name, buy] of Object.entries(buyers)) {
  for (const [path, state] of [["/v2/drop", "paid"], ["/v2/never", "may_have_paid"]] as const) {
    for (const after of ["in the same process", "after a restart"] as const) {
      test(`${name}: an earlier payment is ${state}, and a call stopped early says so ${after}`, { skip: skipOf(name) }, async () => {
        const { createFilePaymentJournal } = await load("sdk/dist/index.js");
        await restart();
        const net = setup();
        const over = after === "after a restart" ? { paymentJournal: createFilePaymentJournal(tmp("j")) } : {};
        assert.equal((await buy(net, path, over)).state, state);
        const signatures = net.w.seen.authorizations.length;
        for (const stop of Object.keys(STOPS)) {
          if (after === "after a restart") await restart();
          net.stop = stop;
          assert.equal((await buy(net, path, over)).state, state, stop);
        }
        assert.equal(net.w.seen.authorizations.length, signatures);
      });
    }
  }

  test(`${name}: with nothing bought before, every early stop says not_paid`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    await restart();
    const net = setup();
    for (const stop of Object.keys(STOPS)) {
      net.stop = stop;
      assert.equal((await buy(net, "/v2/quote", { paymentJournal: createFilePaymentJournal(tmp("j")) })).state, "not_paid", stop);
    }
    assert.equal(net.w.moved(), 0n);
  });

  test(`${name}: a journal that cannot be read never gives not_paid, and the reason is named`, { skip: skipOf(name) }, async () => {
    await restart();
    const net = setup();
    const paymentJournal = { get: async () => { throw new Error("EIO"); }, put: async () => undefined };
    for (const stop of [null, ...Object.keys(STOPS)]) {
      net.stop = stop;
      const r = await buy(net, "/v2/quote", { paymentJournal });
      assert.equal(r.state, "may_have_paid", String(stop));
      if (name !== "payChecked") assert.match(r.codes, /journal_unreadable/, String(stop));
    }
    assert.equal(net.w.moved(), 0n);
  });
}

// Early stops inside one function, which no change of the network reaches.
test("payChecked: stops made by its own rules and store still report the earlier payment", async () => {
  const { payChecked } = await load("sdk/dist/pay-checked.js");
  const { createFilePaymentJournal } = await load("sdk/dist/index.js");
  for (const [path, state] of [["/v2/drop", "paid"], ["/v2/never", "may_have_paid"]] as const) {
    await restart();
    const net = setup();
    const paymentJournal = createFilePaymentJournal(tmp("j"));
    const call = (over: Any = {}) =>
      payChecked({ url: SELLER + path, amountUsd: 0.05, rules: { maxPerTxUsd: 1 }, store: join(tmp("pc"), "d.jsonl"), paymentJournal, ...common(net, over) });
    assert.equal((await call()).paymentState, state);
    await restart();
    const ruled = await call({ rules: { maxPerTxUsd: 0.001 } });
    assert.ok(ruled.refusedBy);
    assert.equal(ruled.paymentState, state);
    const unpayable = await call({ account: { address: net.w.buyer.address, signTypedData: async () => { throw new Error("locked"); } } });
    assert.equal(unpayable.paymentState, state);
  }
});

test("payChecked: a store that cannot be read may hold a payment, and one that cannot be created holds none", async () => {
  const { payChecked } = await load("sdk/dist/pay-checked.js");
  await restart();
  const net = setup();
  const call = (store: string) => payChecked({ url: `${SELLER}/v2/quote`, amountUsd: 0.05, rules: { maxPerTxUsd: 1 }, store, ...common(net, {}) });
  const broken = join(tmp("pc"), "d.jsonl");
  writeFileSync(broken, "{not json\n");
  const unread = await call(broken);
  assert.deepEqual([unread.refusedBy, unread.paymentState], ["store_unreadable", "may_have_paid"]);
  const file = join(tmp("pc"), "file");
  writeFileSync(file, "");
  const absent = await call(join(file, "d.jsonl"));
  assert.deepEqual([absent.refusedBy, absent.paymentState], ["store_unreadable", "not_paid"]);
  assert.equal(net.w.moved(), 0n);
});

for (const name of ["langchain", "ai-sdk", "agentkit"]) {
  test(`${name}: stops made by the tool itself still report the earlier payment, also after a restart`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    for (const [path, state] of [["/v2/drop", "paid"], ["/v2/never", "may_have_paid"]] as const) {
      await restart();
      const net = setup();
      const base = { allowedHosts: ["seller.example"], maxUsd: 0.05, paymentJournal: createFilePaymentJournal(tmp("j")), ...common(net, {}) };
      const url = SELLER + path;
      assert.equal((await executeVet402Pay({ url }, bindVet402PayTool(base))).paymentState, state);
      const slow = async (input: Any, init: Any) =>
        String(input).startsWith(SELLER) ? new Promise<Response>(() => undefined) : net.fetch(input, init);
      const cases: [string, Any, Any][] = [
        ["host_not_allowed", { url }, { allowedHosts: ["other.example"] }],
        ["allowed_hosts_required", { url }, { allowedHosts: undefined }],
        ["tool_input_policy_field", { url, maxUsd: 1 }, {}],
        ["forbidden_header", { url, headers: { cookie: "a" } }, {}],
        ["tool_input_invalid_headers", { url, headers: [1] }, {}],
        ["max_total_usd_exceeded", { url }, { maxTotalUsd: 0.01 }],
        ["fetch_timeout", { url }, { fetch: slow, fetchTimeoutMs: 50 }],
        ["continue_from_unknown", { url, continueFrom: "nope:0" }, {}],
      ];
      for (const [reason, input, over] of cases) {
        await restart();
        assert.equal((await executeVet402Pay({ url }, bindVet402PayTool(base))).paymentState, state, `seed ${reason}`);
        const r = await executeVet402Pay(input, bindVet402PayTool({ ...base, ...over }));
        assert.ok(r.reasonCodes.includes(reason), `${reason}: ${r.reasonCodes}`);
        assert.equal(r.paymentState, state, reason);
        assert.doesNotMatch(r.guidance, /not made|No money moved/, reason);
        assert.ok(r.receipt?.nonce, reason);
      }
      await restart();
      const unbound = await executeVet402Pay({ url }, base);
      assert.deepEqual([unbound.reasonCodes, unbound.paymentState], [["tool_not_bound"], state]);
    }
  });

  test(`${name}: host_not_allowed after an unsettled POST on another body answers not_paid`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const base = bindVet402PayTool({
      allowedHosts: ["seller.example"],
      maxUsd: 0.05,
      paymentJournal: createFilePaymentJournal(tmp(`j-unsettled-${name}`)),
      ...common(net, {}),
    });
    const first = {
      url: `${SELLER}/v2/cut`,
      method: "POST",
      body: '{"q":"one"}',
      headers: { "content-type": "application/json" },
    };
    assert.equal((await executeVet402Pay(first, base)).paymentState, "paid");
    const signatures = net.w.seen.authorizations.length;
    const r = await executeVet402Pay(
      { url: `${SELLER}/v2/cut`, method: "POST", body: '{"q":"two"}', headers: { "content-type": "application/json" } },
      bindVet402PayTool({ ...base, allowedHosts: ["other.example"] }),
    );
    assert.deepEqual([r.reasonCodes[0], r.paymentState], ["host_not_allowed", "not_paid"]);
    assert.equal(net.w.seen.authorizations.length, signatures);
  });

  test(`${name}: host_not_allowed after an unsettled POST on the same body still reports it`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const seed = {
      url: `${SELLER}/v2/cut`,
      method: "POST",
      body: '{"q":"one"}',
      headers: { "content-type": "application/json" },
    };
    const base = bindVet402PayTool({
      allowedHosts: ["seller.example"],
      maxUsd: 0.05,
      paymentJournal: createFilePaymentJournal(tmp(`j-same-${name}`)),
      ...common(net, {}),
    });
    assert.equal((await executeVet402Pay(seed, base)).status, "failed");
    const r = await executeVet402Pay(seed, bindVet402PayTool({ ...base, allowedHosts: ["other.example"] }));
    assert.equal(r.reasonCodes[0], "host_not_allowed");
    assert.equal(r.paymentState, "paid");
    assert.ok(r.receipt?.nonce);
  });

  test(`${name}: host_not_allowed after restart with another body answers not_paid while the journal still holds one signature`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const journal = createFilePaymentJournal(tmp(`j-hna-${name}`));
    const paid = {
      url: `${SELLER}/v2/cut`,
      method: "POST",
      body: '{"q":"one"}',
      headers: { "content-type": "application/json" },
    };
    const seedOpts = { allowedHosts: ["seller.example"], maxUsd: 0.05, paymentJournal: journal, ...common(net, {}) };
    assert.equal((await executeVet402Pay(paid, bindVet402PayTool(seedOpts))).paymentState, "paid");
    const signatures = net.w.seen.authorizations.length;
    await restart();
    const r = await executeVet402Pay(
      { url: `${SELLER}/v2/cut`, method: "POST", body: '{"q":"two"}', headers: { "content-type": "application/json" } },
      bindVet402PayTool({ ...seedOpts, allowedHosts: ["other.example"] }),
    );
    assert.deepEqual([r.reasonCodes[0], r.paymentState], ["host_not_allowed", "not_paid"]);
    assert.equal(net.w.seen.authorizations.length, signatures);
  });

  test(`${name}: a numeric method and object body still see an earlier unsettled payment`, { skip: skipOf(name) }, async () => {
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const base = bindVet402PayTool({ allowedHosts: ["seller.example"], maxUsd: 0.05, ...common(net, {}) });
    const paid = {
      url: `${SELLER}/v2/cut`,
      method: "POST",
      body: '{"q":"one"}',
      headers: { "content-type": "application/json" },
    };
    assert.equal((await executeVet402Pay(paid, base)).paymentState, "paid");
    const method = await executeVet402Pay({ url: `${SELLER}/v2/cut`, method: 42, body: { q: "one" } }, base);
    assert.equal(method.reasonCodes[0], "tool_input_invalid_method");
    assert.equal(method.paymentState, "paid");
    const body = await executeVet402Pay({ url: `${SELLER}/v2/cut`, method: "POST", body: { q: "one" } }, base);
    assert.equal(body.reasonCodes[0], "tool_input_invalid_body");
    assert.equal(body.paymentState, "paid");
  });

  test(`${name}: POST with body on early refusals still reports the earlier payment in the same process`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const base = bindVet402PayTool({
      allowedHosts: ["seller.example"],
      maxUsd: 0.05,
      paymentJournal: createFilePaymentJournal(tmp("j-post-same")),
      ...common(net, {}),
    });
    const paid = {
      url: `${SELLER}/v2/drop`,
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    };
    assert.equal((await executeVet402Pay(paid, base)).paymentState, "paid");
    for (const [reason, input, over] of [
      ["forbidden_header", { ...paid, headers: { ...paid.headers, cookie: "a" } }, {}],
      ["host_not_allowed", paid, { allowedHosts: ["other.example"] }],
      ["tool_input_invalid_body", { ...paid, body: 1 }, {}],
      ["continue_from_unknown", { ...paid, continueFrom: "nope:0" }, {}],
    ] as const) {
      const r = await executeVet402Pay(input, bindVet402PayTool({ ...base, ...over }));
      assert.ok(r.reasonCodes.includes(reason), reason);
      assert.equal(r.paymentState, "paid", reason);
      assert.ok(r.receipt?.nonce, reason);
    }
  });

  test(`${name}: POST with body on early refusals still reports the earlier payment after a restart`, { skip: skipOf(name) }, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const base = { allowedHosts: ["seller.example"], maxUsd: 0.05, paymentJournal: createFilePaymentJournal(tmp("j-post")), ...common(net, {}) };
    const paid = {
      url: `${SELLER}/v2/never`,
      method: "POST",
      body: '{"q":1}',
      headers: { "content-type": "application/json" },
    };
    assert.equal((await executeVet402Pay(paid, bindVet402PayTool(base))).paymentState, "may_have_paid");
    await restart();
    const r = await executeVet402Pay({ ...paid, headers: { ...paid.headers, cookie: "a" } }, bindVet402PayTool(base));
    assert.ok(r.reasonCodes.includes("forbidden_header"));
    assert.equal(r.paymentState, "may_have_paid");
    assert.ok(r.receipt?.nonce);
  });

  test(`${name}: reading on in an answer that was bought does not say not_paid`, { skip: skipOf(name) }, async () => {
    const { bindVet402PayTool, executeVet402Pay } = await load(`${name}/dist/pay-tool-core.js`);
    await restart();
    const net = setup();
    const tool = bindVet402PayTool({ allowedHosts: ["seller.example"], maxUsd: 0.05, ...common(net, {}) });
    const first = await executeVet402Pay({ url: `${SELLER}/big?n=50000` }, tool);
    const next = await executeVet402Pay({ url: `${SELLER}/big?n=50000`, continueFrom: first.continueFrom }, tool);
    assert.equal(next.paymentState, "paid");
    assert.match(next.guidance, /This call paid nothing/);
    assert.equal(net.w.moved(), PRICE);
  });
}

test("findAndPay: a list that cannot be read, is empty or changed does not hide the payment for the same job", async () => {
  const { findAndPay, createFindAndPaySignatureStore } = await load("sdk/dist/index.js");
  for (const source of [{ q: "quote" }, { url: `${SELLER}/v2/listed` }]) {
    for (const [path, state] of [["/v2/drop", "paid"], ["/v2/never", "may_have_paid"]] as const) {
      await restart();
      const net = setup();
      let list: () => Response = () => Response.json({ alternatives: [{ url: SELLER + path }] });
      const fetchFn = async (input: Any, init: Any) => (String(input).includes("/api/v1/find") ? list() : net.fetch(input, init));
      const signatureStore = createFindAndPaySignatureStore();
      const go = () => findAndPay(source, undefined, { signatureStore, account: net.w.buyer, fetch: fetchFn, maxUsd: 0.05, chainCheckMs: 0 });
      assert.equal((await go()).paymentState, state);
      const lists: (() => Response)[] = [
        () => { throw new TypeError("fetch failed"); },
        () => new Response("no", { status: 500 }),
        () => new Response("not json"),
        () => Response.json([]),
        () => Response.json({}),
        () => Response.json({ alternatives: [] }),
        () => Response.json({ alternatives: [{ url: `${SELLER}/v2/quote` }] }),
      ];
      for (const [i, answer] of lists.entries()) {
        list = answer;
        assert.equal((await go()).paymentState, state, `list ${i}`);
      }
      assert.equal(net.w.seen.authorizations.length, 1, "another seller is not paid for the same job");
    }
  }
});

test("safePay: an alternative that was paid before stops the job instead of sending it to the next seller", async () => {
  const { safePay } = await load("sdk/dist/index.js");
  await restart();
  const net = setup();
  const hash = `sha256:${"a".repeat(64)}`;
  await safePay(`${SELLER}/v2/never`, undefined, { maxUsd: 0.05, ...common(net, {}) });
  const fetchFn = async (input: Any, init: Any) => {
    const url = new URL(String(input?.url ?? input));
    if (url.href === `${SELLER}/v2/never`) throw new TypeError("fetch failed");
    const res = await net.w.fetch(input, init);
    if (!url.pathname.endsWith("/decision")) return res;
    const body = (await res.json()) as Any;
    const first = net.w.seen.api.filter((p: string) => p.endsWith("/decision")).length === net.first;
    const row = (path: string) => ({ resourceUrl: SELLER + path, host: "seller.example", network: null, deliveredCount: 1, lastDeliveredAt: "", inputShapeHash: hash });
    return Response.json({ ...body, inputShapeHash: hash, ...(first ? { recommendation: "BLOCK", alternatives: [row("/v2/never"), row("/v2/quote")] } : {}) });
  };
  net.first = net.w.seen.api.filter((p: string) => p.endsWith("/decision")).length + 1;
  const r = await safePay(`${SELLER}/v2/start`, undefined, { maxUsd: 0.05, ...common(net, {}), fetch: fetchFn });
  assert.equal(r.attempts.length, 2, JSON.stringify(r.attempts));
  assert.deepEqual([r.status, r.paymentState], ["authorization_pending", "may_have_paid"]);
  assert.equal(net.w.seen.authorizations.length, 1);
});

test("a fetch of your own that answers without headers and without a body cannot hide the payment", async () => {
  await restart();
  for (const name of Object.keys(buyers)) {
    if (skipOf(name) !== false) continue;
    const net = setup();
    const real = net.fetch;
    net.fetch = async (input: Any, init: Any) => {
      const paying = new Headers(init?.headers).has("payment-signature");
      const res = await real(input, init);
      return paying && String(input).startsWith(SELLER) ? { status: 200 } : res;
    };
    for (let i = 0; i < 2; i += 1) assert.equal((await buyers[name]!(net, "/v2/quote", {})).state, "paid", name);
    assert.equal(net.w.moved(), PRICE, `${name}: nothing arrived that can be read, so the request is held`);
  }
});

// The table above lists the stops there are today. These keep a new one from going around the lookup.
test("every not_paid in the source is written where the earlier payment is looked up afterwards", () => {
  const count = (file: string, what: RegExp) => [...readFileSync(resolve("packages", file), "utf8").matchAll(what)].length;
  const state = /paymentState: "not_paid"|payment_state: "not_paid"/g;
  const allowed: Record<string, number> = {
    "sdk/src/pay.ts": 1, "sdk/src/pay-or-refuse.ts": 1, "sdk/src/pay-checked.ts": 1, "sdk/src/find-and-pay.ts": 1, "sdk/src/find-and-buy.ts": 2, "sdk/src/payment-guard.ts": 1,
    "langchain/src/pay-tool-core.ts": 1, "ai-sdk/src/pay-tool-core.ts": 1, "agentkit/src/pay-tool-core.ts": 1,
    "mcp-server/src/safe-pay-tool.ts": 1, "mcp-server/src/pay-if-trusted.ts": 1,
  };
  for (const pkg of ["sdk", "langchain", "ai-sdk", "agentkit", "mcp-server", "vet402"]) {
    for (const file of readdirSync(resolve("packages", pkg, "src"))) {
      const path = `${pkg}/src/${file}`;
      if (file.endsWith(".ts")) assert.equal(count(path, state), allowed[path] ?? 0, path);
    }
  }
  assert.equal(count("vet402/src/cli.ts", /payOrRefuse|safePay|signTypedData|PRIVATE_KEY/g), 0, "the CLI never pays");
});
