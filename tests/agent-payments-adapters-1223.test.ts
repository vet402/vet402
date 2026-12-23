// The LangChain, Vercel AI SDK and Coinbase AgentKit tools, called the way each framework calls them, against an
// official x402 seller (tests/_official-x402-seller.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const DIST = process.env.ADAPTER_DIST ?? "dist";
const load = (path: string): Promise<Any> => import(resolve("packages", path));
const missing = ["langchain", "ai-sdk", "agentkit"].filter((p) => !existsSync(resolve("packages", p, "node_modules/@vet402/sdk")));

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
