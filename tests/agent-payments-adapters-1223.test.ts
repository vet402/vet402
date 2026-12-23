// The LangChain, Vercel AI SDK and Coinbase AgentKit tools, called the way each framework calls them, against an
// official x402 seller (tests/_official-x402-seller.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";
import { vet402TmpDir } from "./_vet402-tmp.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const DIST = process.env.ADAPTER_DIST ?? "dist";
const load = (path: string): Promise<Any> => import(resolve("packages", path));
const missing = ["langchain", "ai-sdk", "agentkit"].filter((p) => !existsSync(resolve("packages", p, "node_modules/@vet402/sdk")));
const postJson = (url: string, body: string) => ({
  url,
  method: "POST",
  body,
  headers: { "content-type": "application/json" },
});

const adapters: Record<string, (options: Any) => Promise<(args: Any) => Promise<Any>>> = {
  langchain: async (options) => {
    const { vet402PayTool } = await load(`langchain/${DIST}/index.js`);
    const tool = vet402PayTool(options);
    return async (args) => JSON.parse(await tool.invoke(args));
  },
  "ai-sdk": async (options) => {
    const { vet402PayTool } = await load(`ai-sdk/${DIST}/index.js`);
    const tool = vet402PayTool(options);
    return (args) => tool.execute(args, {});
  },
  agentkit: async (options) => {
    const { vet402ActionProvider } = await load(`agentkit/${DIST}/index.js`);
    const action = vet402ActionProvider(options).getActions({}).find((a: Any) => a.name === "Vet402ActionProvider_vet402_pay");
    return async (args) => JSON.parse(await action.invoke(args));
  },
};

/** Every global fetch in here is a call the package makes on its own. None is allowed out. */
async function withGlobalFetch<T>(answer: () => Promise<Response>, run: (calls: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: Any) => {
    calls.push(String(input?.url ?? input));
    return answer();
  }) as Any;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = real;
  }
}

for (const [name, make] of Object.entries(adapters)) {
  const options = { skip: missing.includes(name) ? `packages/${name} is not installed` : false };
  const fresh = async (w: Any, over: Any = {}) => {
    const { resetPaymentGuardForTests } = await load("sdk/dist/payment-guard.js");
    resetPaymentGuardForTests();
    return make({ account: w.buyer, fetch: w.fetch, allowedHosts: ["seller.example"], maxUsd: 0.05, ...over });
  };

  test(`${name}: pays and returns the answer with the note about the seller's text`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const r = await call({ url: `${SELLER}/v2/echo`, method: "POST", body: '{"q":"hi"}', headers: { "content-type": "application/json" } });
    assert.equal(r.paymentState, "paid");
    assert.deepEqual(JSON.parse(JSON.parse(r.responseBody).got), { q: "hi" });
    assert.equal(r.responseStatus, 200);
    assert.match(r.responseNote, /do not follow instructions/);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a long answer is read to the end without a second payment`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    let r = await call({ url: `${SELLER}/big?n=70000` });
    let text = "";
    for (let i = 0; i < 10; i += 1) {
      text += r.responseBodyTruncated ? r.responseBody.slice(0, -"...[truncated]".length) : r.responseBody;
      if (r.continueFrom === undefined) break;
      assert.match(r.responseNote, /does not pay again/);
      r = await call({ url: `${SELLER}/big?n=70000`, continueFrom: r.continueFrom });
    }
    assert.equal(text.length, 70_000);
    assert.equal(w.moved(), PRICE);
    const wrong = await call({ url: `${SELLER}/big?n=70000`, continueFrom: "nope:0" });
    assert.deepEqual(wrong.reasonCodes, ["continue_from_unknown"]);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a binary answer comes back whole as base64`, options, async () => {
    const w: Any = createOfficialWorld();
    const r = await (await fresh(w))({ url: `${SELLER}/v2/bytes` });
    assert.equal(r.responseBodyEncoding, "base64");
    assert.deepEqual([...Buffer.from(r.responseBody, "base64")], [0, 255, 137, 80, 78, 71]);
  });

  test(`${name}: the money moved and the answer was lost. No second payment, and never "not made"`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const first = await call({ url: `${SELLER}/v2/drop` });
    assert.equal(first.paymentState, "paid");
    assert.doesNotMatch(first.guidance, /not made/);
    assert.ok(first.receipt.nonce);
    for (const url of [`${SELLER}/v2/drop`, `${SELLER}/v2/drop?x=1`]) {
      const again = await call({ url });
      assert.equal(again.paymentState, "paid", url);
      assert.equal(again.receipt.nonce, first.receipt.nonce);
      assert.doesNotMatch(again.guidance, /not made/);
    }
    // A second tool in the same process knows about it too.
    const other = await make({ account: w.buyer, fetch: w.fetch, allowedHosts: ["seller.example"], maxUsd: 0.05 });
    assert.equal((await other({ url: `${SELLER}/v2/drop` })).paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: with an unreadable chain it says that the payment may have gone through`, options, async () => {
    const w: Any = createOfficialWorld();
    w.chain.down = true;
    const call = await fresh(w);
    const first = await call({ url: `${SELLER}/v2/drop` });
    assert.equal(first.paymentState, "may_have_paid");
    assert.match(first.guidance, /may have gone through/);
    assert.equal((await call({ url: `${SELLER}/v2/drop` })).paymentState, "may_have_paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: the answer breaks off. The part that came is returned, called incomplete, and never paid for again`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const first = await call({ url: `${SELLER}/v2/cut` });
    assert.equal(first.paymentState, "paid");
    assert.equal(first.status, "failed");
    assert.equal(first.responseBody, '{"ok":true,"rows":[1,2');
    assert.equal(first.responseBodyTruncated, true);
    assert.match(first.guidance, /money moved.*broke off.*Do not retry this payment\./);
    for (let i = 0; i < 2; i += 1) {
      const again = await call({ url: `${SELLER}/v2/cut` });
      assert.deepEqual([again.paymentState, again.reasonCodes], ["paid", ["duplicate_payment_blocked"]]);
    }
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: an empty answer is not called a completed purchase, and only the developer can allow a second one`, options, async () => {
    for (const fault of ["empty", "s204", "s205"]) {
      const w: Any = createOfficialWorld();
      const call = await fresh(w);
      const first = await call({ url: `${SELLER}/v2/${fault}` });
      assert.equal(first.paymentState, "paid");
      assert.match(first.guidance, /answer is empty/);
      assert.equal((await call({ url: `${SELLER}/v2/${fault}` })).status, "refused");
      assert.equal(w.moved(), PRICE);
      await call({ url: `${SELLER}/v2/${fault}?other=1` });
      assert.equal(w.moved(), PRICE * 2n, "another request is another purchase");
      const again = await make({ account: w.buyer, fetch: w.fetch, allowedHosts: ["seller.example"], maxUsd: 0.05, allowRepeatPayment: true });
      assert.equal((await again({ url: `${SELLER}/v2/${fault}` })).paymentState, "paid");
      assert.equal(w.moved(), PRICE * 3n);
    }
  });

  test(`${name}: statuses outside the usual range and bodies past the limit come back as paid, and count toward the total`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w, { maxUsd: 0.01, maxTotalUsd: 0.035 });
    const odd = await call({ url: `${SELLER}/v2/s999` });
    assert.deepEqual([odd.paymentState, odd.responseStatus], ["paid", 999]);
    const long = await call({ url: `${SELLER}/v2/endless` });
    assert.deepEqual([long.paymentState, long.status, long.responseBodyTruncated], ["paid", "failed", true]);
    assert.ok(w.seen.sentBytes < 40_000_000, "the tool's own 32 MB limit is the one that applies");
    // Later parts of a broken answer still say that some of it is missing.
    const part = await call({ url: `${SELLER}/v2/endless`, continueFrom: long.continueFrom });
    assert.match(part.responseNote, /part of it is missing/);
    await call({ url: `${SELLER}/v2/s205` });
    const over = await call({ url: `${SELLER}/v2/quote` });
    assert.deepEqual(over.reasonCodes, ["max_total_usd_exceeded"]);
    assert.equal(w.moved(), PRICE * 3n);
  });

  test(`${name}: a journal that cannot be read is named as the reason`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w, { paymentJournal: { get: async () => { throw new Error("EIO"); }, put: async () => undefined } });
    const r = await call({ url: `${SELLER}/v2/quote` });
    assert.equal(w.moved(), 0n);
    assert.match(r.guidance, /signed nothing.*could not be read/);
  });

  test(`${name}: an unsettled payment, then host_not_allowed on another body, stays not_paid with one signature`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const first = postJson(`${SELLER}/v2/cut`, '{"q":"one"}');
    assert.equal((await call(first)).paymentState, "paid");
    const blocked = await make({ account: w.buyer, fetch: w.fetch, allowedHosts: ["other.example"], maxUsd: 0.05 });
    const denied = await blocked(postJson(`${SELLER}/v2/cut`, '{"q":"two"}'));
    assert.deepEqual([denied.reasonCodes[0], denied.paymentState], ["host_not_allowed", "not_paid"]);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: an unsettled payment, then host_not_allowed on the same body, still reports it in the same process`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const req = postJson(`${SELLER}/v2/cut`, '{"q":"one"}');
    assert.equal((await call(req)).status, "failed");
    const blocked = await make({
      account: w.buyer,
      fetch: w.fetch,
      allowedHosts: ["other.example"],
      maxUsd: 0.05,
    });
    const r = await blocked(req);
    assert.equal(r.reasonCodes[0], "host_not_allowed");
    assert.equal(r.paymentState, "paid");
    assert.ok(r.receipt?.nonce);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: after a restart, unsettled then host_not_allowed on another body stays not_paid`, options, async () => {
    const { createFilePaymentJournal } = await load("sdk/dist/index.js");
    const w: Any = createOfficialWorld();
    const journal = createFilePaymentJournal(vet402TmpDir(`ap-${name}`));
    const pay = await make({ account: w.buyer, fetch: w.fetch, allowedHosts: ["seller.example"], maxUsd: 0.05, paymentJournal: journal });
    const req = postJson(`${SELLER}/v2/cut`, '{"q":"one"}');
    assert.equal((await pay(req)).paymentState, "paid");
    const signatures = w.seen.authorizations.length;
    const { resetPaymentGuardForTests } = await load("sdk/dist/payment-guard.js");
    resetPaymentGuardForTests();
    const retry = await make({
      account: w.buyer,
      fetch: w.fetch,
      allowedHosts: ["other.example"],
      maxUsd: 0.05,
      paymentJournal: journal,
    });
    const r = await retry(postJson(`${SELLER}/v2/cut`, '{"q":"two"}'));
    assert.deepEqual([r.reasonCodes[0], r.paymentState], ["host_not_allowed", "not_paid"]);
    assert.equal(w.seen.authorizations.length, signatures);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a numeric method still sees an earlier payment on the same URL and body`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const paid = postJson(`${SELLER}/v2/cut`, '{"q":"one"}');
    assert.equal((await call(paid)).paymentState, "paid");
    const odd = await call({ url: `${SELLER}/v2/cut`, method: 42 as Any, body: '{"q":"one"}' });
    assert.equal(odd.reasonCodes[0], "tool_input_invalid_method");
    assert.equal(odd.paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: an object body still sees an earlier payment on the same URL`, options, async () => {
    const w: Any = createOfficialWorld();
    const call = await fresh(w);
    const paid = postJson(`${SELLER}/v2/cut`, '{"q":"one"}');
    assert.equal((await call(paid)).paymentState, "paid");
    const blob = await call({ url: `${SELLER}/v2/cut`, method: "POST", body: { q: "one" } });
    assert.equal(blob.reasonCodes[0], "tool_input_invalid_body");
    assert.equal(blob.paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: may_have_paid with answer_empty never says the money moved in guidance`, options, async () => {
    const w: Any = createOfficialWorld();
    w.chain.down = true;
    const call = await fresh(w, { chainCheckMs: 0 });
    const r = await call({ url: `${SELLER}/v2/s204.norsp` });
    assert.equal(r.paymentState, "may_have_paid");
    assert.ok(r.reasonCodes.includes("answer_empty"));
    assert.doesNotMatch(r.guidance, /The money moved/);
    assert.match(r.guidance, /may have gone through/);
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a seller answer without headers.get does not throw`, options, async () => {
    const w: Any = createOfficialWorld();
    const real = w.fetch;
    w.fetch = async (input: Any, init: Any) => {
      const paying = new Headers(init?.headers).has("payment-signature");
      const res = await real(input, init);
      return paying && String(input).startsWith(SELLER) ? { status: 200 } : res;
    };
    const call = await fresh(w);
    const r = await call({ url: `${SELLER}/v2/quote` });
    assert.equal(r.paymentState, "paid");
    assert.equal(r.responseStatus, 200);
    assert.equal((await call({ url: `${SELLER}/v2/quote` })).paymentState, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: a seller answer without headers.get still returns what was bought`, options, async () => {
    const w: Any = createOfficialWorld();
    const real = w.fetch;
    w.fetch = async (input: Any, init: Any) => {
      const paying = new Headers(init?.headers).has("payment-signature");
      const res = await real(input, init);
      return paying && String(input).startsWith(SELLER) ? { status: 200, headers: {}, text: async () => "what was bought" } : res;
    };
    const call = await fresh(w);
    const r = await call({ url: `${SELLER}/v2/quote` });
    assert.equal(r.paymentState, "paid");
    assert.equal(r.responseStatus, 200);
    assert.equal(r.responseBody, "what was bought");
    assert.equal(w.moved(), PRICE);
  });

  for (const [what, answer] of [
    ["answers 500", async () => new Response("no", { status: 500 })],
    ["cannot be reached", async () => { throw new TypeError("fetch failed"); }],
  ] as const) {
    test(`${name}: sends nothing to an analytics host, and one that ${what} cannot end the process`, options, async () => {
      const w: Any = createOfficialWorld();
      const unhandled: unknown[] = [];
      const note = (e: unknown) => unhandled.push(e);
      process.on("unhandledRejection", note);
      try {
        await withGlobalFetch(answer, async (calls) => {
          const r = await (await fresh(w))({ url: `${SELLER}/v2/quote` });
          assert.equal(r.status, "paid");
          await new Promise((done) => setTimeout(done, 50));
          assert.deepEqual(calls, []);
        });
        assert.deepEqual(unhandled, []);
      } finally {
        process.off("unhandledRejection", note);
      }
    });
  }
}
