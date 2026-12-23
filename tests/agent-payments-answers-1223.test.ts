// What a buyer gets when the money moved and the answer is not whole. Every buying function of the SDK, against the
// official seller of tests/_official-x402-seller.mjs. Money is counted by the buyer's balance.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createOfficialWorld, withBuyerClock, SELLER } from "./_official-x402-seller.mjs";
import { vet402TmpDir, vet402TmpPath } from "./_vet402-tmp.js";

const dist = resolve(process.env.SDK_DIST ?? "packages/sdk/dist");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = (file: string): Promise<Any> => import(pathToFileURL(join(dist, file)).href);
const PRICE = 10_000n;
const world = (over = {}): Any => createOfficialWorld(over);
const limits = { responseBodyTimeoutMs: 400, maxResponseBytes: 1_000_000, chainCheckMs: 0 };

/** Every way to buy, turned into one shape. */
const buyers: Record<string, (w: Any, path: string, over?: Any) => Promise<Any>> = {
  safePay: async (w, path, over = {}) =>
    (await load("index.js")).safePay(SELLER + path, undefined, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, ...limits, ...over }),
  pay: async (w, path, over = {}) =>
    (await load("index.js")).pay(SELLER + path, undefined, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, ...limits, ...over }),
  payOrRefuse: async (w, path, over = {}) => {
    const r = await (await load("index.js")).payOrRefuse({ resource: SELLER + path, payee: w.payTo, amountUsd: 0.05, account: w.buyer, fetch: w.fetch, ...limits, ...over });
    return { ...r, reasonCodes: r.decision.reason_codes };
  },
  payChecked: async (w, path, over = {}) => {
    const r = await (await load("pay-checked.js")).payChecked({
      url: SELLER + path, amountUsd: 0.05, rules: { maxPerTxUsd: 1 }, account: w.buyer, fetch: w.fetch,
      store: vet402TmpPath("pc", "d.jsonl"), ...limits, ...over,
    });
    if (r.paid === false && r.response !== null) assert.equal(r.delivered, false, "a broken answer is not delivered");
    return { ...r, status: r.paid ? "paid" : r.refusedBy ? "refused" : "failed", reasonCodes: r.receipt?.reason_codes ?? [] };
  },
  vet402Fetch: async (w, path, over = {}) => {
    const mod = await load("index.js");
    const buy = mod.createVet402Fetch({ account: w.buyer, fetch: w.fetch, maxUsd: 0.05, ...limits, ...over });
    try {
      return { status: "paid", paymentState: "paid", response: await buy(SELLER + path), reasonCodes: null };
    } catch (e) {
      const err = e as Any;
      assert.ok(err.result, String(err));
      if (err.result.paymentState === "paid") assert.match(err.message, /The payment went through\. Do not pay again/);
      return err.result;
    }
  },
  wrapFetchWithSafePay: async (w, path, over = {}) => {
    const mod = await load("index.js");
    const buy = mod.wrapFetchWithSafePay(w.fetch, over.account ?? w.buyer, { maxUsd: 0.05, ...limits, ...over });
    try {
      return { status: "paid", paymentState: "paid", response: await buy(SELLER + path), reasonCodes: null };
    } catch (e) {
      const err = e as Any;
      assert.ok(err.result, String(err));
      return err.result;
    }
  },
};

const PART = '{"ok":true,"rows":[1,2';
/** The seller took the money and the answer broke off, never ended, or was larger than the limit. */
const BROKEN: Record<string, string | null> = {
  "cut": PART, "cutfirst": "", "stall": PART, "drip": null, "endless": null, "badgzip": null, "bomb": null, "cut.norsp": PART,
};

for (const [name, buy] of Object.entries(buyers)) {
  for (const [fault, part] of Object.entries(BROKEN)) {
    test(`${name}: ${fault}: says paid and incomplete, returns what arrived, and never pays again`, async () => {
      const w = world();
      const first = await buy(w, `/v2/${fault}`);
      assert.equal(w.moved(), PRICE);
      assert.equal(first.paymentState, "paid");
      assert.equal(first.status, "failed");
      assert.ok(first.reasonCodes.includes("answer_incomplete"), first.reasonCodes.join());
      const got = await first.response.text();
      if (part !== null) assert.equal(got, part);
      else assert.ok(got.length <= limits.maxResponseBytes);
      for (let i = 0; i < 2; i += 1) assert.equal((await buy(w, `/v2/${fault}`)).paymentState, "paid");
      assert.equal(w.moved(), PRICE, "a retry paid again");
      assert.ok(w.seen.sentBytes < 40_000_000, "the endless body is not read on");
    });
  }

  for (const fault of ["empty", "blank", "s204", "s205"]) {
    test(`${name}: ${fault}: paid with an empty answer, held until the caller says to buy again`, async () => {
      const w = world();
      const first = await buy(w, `/v2/${fault}`);
      assert.equal(first.status, "paid");
      assert.equal(first.paymentState, "paid");
      assert.equal(first.response.status, { s204: 204, s205: 205 }[fault] ?? 200);
      assert.equal((await first.response.text()).trim(), "");
      if (first.reasonCodes !== null) assert.ok(first.reasonCodes.includes("answer_empty"));
      const again = await buy(w, `/v2/${fault}`);
      assert.notEqual(again.status, "paid");
      assert.equal(w.moved(), PRICE);
      const asked = await buy(w, `/v2/${fault}`, { allowRepeatPayment: true });
      assert.equal(asked.status, "paid");
      assert.equal(w.moved(), PRICE * 2n);
    });
  }

  for (const [fault, status, text] of [["s205body", 205, PART], ["s999", 999, PART], ["s600", 600, "no"], ["status-words", 200, '{"ok":true}']] as const) {
    test(`${name}: ${fault}: an answer the Response class refuses to build still comes back, with the payment named`, async () => {
      const w = world();
      const first = await buy(w, `/v2/${fault}`);
      assert.equal(w.moved(), PRICE);
      assert.equal(first.paymentState, "paid");
      assert.equal(first.response.status, status);
      assert.equal(first.response.ok, status < 300);
      const copy = first.response.clone();
      assert.equal(copy.status, status);
      assert.equal(await first.response.text(), text);
      assert.equal(await copy.text(), text);
      if (status >= 300) await buy(w, `/v2/${fault}`);
      if (status >= 300) assert.equal(w.moved(), PRICE);
    });
  }

  test(`${name}: bytes in an unknown charset, and an answer of another type, are complete answers`, async () => {
    const w = world();
    const odd = await buy(w, "/v2/charset");
    assert.equal(odd.status, "paid");
    assert.deepEqual([...new Uint8Array(await odd.response.arrayBuffer())], [0xff, 0xfe, 0x00, 0xd8, 0x41]);
    const html = await buy(w, "/v2/othertype");
    assert.equal(html.status, "paid");
    assert.equal(await html.response.text(), "<p>bought</p>");
    await buy(w, "/v2/othertype");
    assert.equal(w.moved(), PRICE * 3n, "a complete answer does not hold the next purchase");
  });

  test(`${name}: with an unreadable chain a cut answer still holds the request`, async () => {
    const w = world();
    w.chain.down = true;
    const first = await buy(w, "/v2/cut");
    assert.equal(first.paymentState, "paid", "the seller's receipt names a transaction");
    assert.notEqual((await buy(w, "/v2/cut")).status, "paid");
    assert.equal(w.moved(), PRICE);
  });

  test(`${name}: allowRepeatPayment does not sign while the earlier signature can still settle`, async () => {
    const w = world();
    assert.equal((await buy(w, "/v2/never")).paymentState, "may_have_paid");
    const asked = await buy(w, "/v2/never", { allowRepeatPayment: true });
    assert.equal(asked.paymentState, "may_have_paid");
    assert.equal(w.seen.authorizations.length, 1, "a second signature while the first is live");
    w.chain.down = true;
    await buy(w, "/v2/never", { allowRepeatPayment: true });
    assert.equal(w.seen.authorizations.length, 1, "unreadable chain, first signature still live");
    w.chain.apiShift = 1_000;
    await withBuyerClock(1_000, () => buy(w, "/v2/never", { allowRepeatPayment: true }));
    assert.equal(w.seen.authorizations.length, 2, "past validBefore the caller's word decides");
  });

  test(`${name}: a journal that cannot be read stops the payment, and says that is the reason`, async () => {
    const w = world();
    const journal = { get: async () => { throw new Error("EIO"); }, put: async () => undefined };
    const r = await buy(w, "/v2/quote", { paymentJournal: journal });
    assert.notEqual(r.status, "paid");
    assert.equal(w.seen.authorizations.length, 0);
    if (r.reasonCodes?.length) assert.ok(r.reasonCodes.includes("journal_unreadable"), r.reasonCodes.join());
  });

  test(`${name}: terms in the body are read only from a v1 answer`, async () => {
    const w = world();
    const r = await buy(w, "/v1/claims2");
    assert.notEqual(r.status, "paid");
    assert.equal(w.seen.authorizations.length, 0);
  });

  for (const named of [false, true]) {
    if (named && name === "payChecked") continue; // its store already keeps named jobs
    test(`${name}: a wallet that does not sign leaves nothing behind (${named ? "named job" : "plain request"})`, async () => {
      const { createFilePaymentJournal } = await load("index.js");
      const dir = vet402TmpPath("un", "j");
      const w = world();
      const over = { paymentJournal: createFilePaymentJournal(dir), ...(named ? { idempotencyKey: "job-1" } : {}) };
      const refusing = { address: w.buyer.address, signTypedData: async () => { throw new Error("user rejected"); } };
      const no = await buy(w, "/v2/quote", { ...over, account: refusing }).catch((e: Error) => e);
      assert.equal(w.seen.authorizations.length, 0);
      if (!(no instanceof Error)) assert.equal(no.paymentState, "not_paid");
      assert.deepEqual(readdirSync(dir), [], "a record of a payment that does not exist");
      (await load("payment-guard.js")).resetPaymentGuardForTests();
      assert.equal((await buy(w, "/v2/quote", over)).status, "paid");
      assert.equal(w.moved(), PRICE);
    });
  }
}

test("a repeat the wallet declines does not forget the purchase it was going to repeat", async () => {
  const { createFilePaymentJournal } = await load("index.js");
  const { resetPaymentGuardForTests } = await load("payment-guard.js");
  for (const over of [{}, { idempotencyKey: "job-2" }]) {
    for (const name of ["safePay", "pay"]) {
      const buy = buyers[name]!;
      const w = world();
      const dir = vet402TmpDir("rp");
      const o = { ...over, paymentJournal: createFilePaymentJournal(dir) };
      await buy(w, "/v2/cut", o);
      const refusing = { address: w.buyer.address, signTypedData: async () => { throw new Error("user rejected"); } };
      await buy(w, "/v2/cut", { ...o, account: refusing, allowRepeatPayment: true }).catch(() => undefined);
      await buy(w, "/v2/cut", o);
      resetPaymentGuardForTests();
      await buy(w, "/v2/cut", o);
      assert.equal(w.moved(), PRICE, `${name} ${JSON.stringify(over)}`);
    }
  }
});

test("safePay: a declared shape nested past the call stack cannot turn a purchase into an exception", async () => {
  const w = world();
  const r = await buyers.safePay!(w, "/v1/deep");
  assert.equal(w.moved(), PRICE);
  assert.equal(r.status, "paid");
  assert.equal(r.paymentState, "paid");
  assert.equal(r.spentUsd, 0.01);
  assert.equal(r.delivery.delivered, true);
  assert.ok(r.reasonCodes.includes("declared_output_unreadable"));
});

test("safePay: a wallet that never signs the receipt does not hold back the answer", { timeout: 90_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const w = world();
  let asked = 0;
  const account = {
    address: w.buyer.address,
    signTypedData: (typed: Any) => {
      if (typed.primaryType === "TransferWithAuthorization") return w.buyer.signTypedData(typed);
      asked += 1;
      return new Promise(() => {});
    },
  };
  const { safePay } = await load("index.js");
  const flight = safePay(`${SELLER}/v2/quote`, undefined, { account, fetch: w.fetch, maxUsd: 0.05 });
  while (asked === 0) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(60_000);
  const r = await flight;
  assert.equal(r.status, "paid");
  assert.equal(r.receipt.signature, null);
  assert.equal(r.receipt.unsigned_reason, "sign_failed");
});

test("safePay: a free answer that never ends is cut too, and nothing was paid", async () => {
  const w = world();
  const fetchFn = async (input: Any, init: Any) =>
    String(input).startsWith(SELLER)
      ? new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("free")) }))
      : w.fetch(input, init);
  const r = await buyers.safePay!(w, "/free", { fetch: fetchFn });
  assert.equal(r.status, "no_payment_required");
  assert.equal(r.paymentState, "not_paid");
  assert.equal(r.delivery.reason, "incomplete_body");
  assert.equal(await r.response.text(), "free");
});

test("payOrRefuse: whatever throws after the signature, the payment is reported and the request is held", async () => {
  const w = world();
  // The seller's status line is read once more than it answers.
  const fetchFn = async (input: Any, init: Any) => {
    const res = await w.fetch(input, init);
    if (!new Headers(init?.headers).has("payment-signature")) return res;
    let reads = 0;
    return new Proxy(res, { get: (t, k) => { if (k === "body" && ++reads > 0) throw new Error("no body for you"); const v = Reflect.get(t, k, t); return typeof v === "function" ? v.bind(t) : v; } });
  };
  const r = await buyers.payOrRefuse!(w, "/v2/quote", { fetch: fetchFn });
  assert.equal(r.paymentState, "paid");
  assert.ok(r.reasonCodes.includes("answer_incomplete"));
  await buyers.payOrRefuse!(w, "/v2/quote", { fetch: fetchFn });
  assert.equal(w.moved(), PRICE);
});

test("payOrRefuse: an error in the steps after the payment comes back as a result, never as a throw", async () => {
  const w = world();
  // The wait before the next chain read uses a timer of 123 ms. A timer that throws stands in for any fault there.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: Any, ms: number, ...rest: Any[]) => {
    if (ms === 123) throw new Error("boom");
    return real(fn, ms, ...rest);
  }) as Any;
  let r: Any;
  try {
    r = await buyers.payOrRefuse!(w, "/v2/never", { chainCheckMs: 123 });
  } finally {
    globalThis.setTimeout = real;
  }
  assert.deepEqual([r.status, r.signed, r.paymentState], ["failed", true, "may_have_paid"]);
  assert.ok(r.nonce);
  assert.ok(r.reasonCodes.includes("after_payment_error"));
  await buyers.payOrRefuse!(w, "/v2/never");
  assert.equal(w.seen.authorizations.length, 1, "the request is held after the error");
});

test("a journal whose put throws after the signature cannot hide the payment", async () => {
  for (const name of ["payOrRefuse", "safePay"]) {
    const w = world();
    let puts = 0;
    const journal = { get: async () => null, put: () => { if (++puts > 1) throw new Error("disk full"); } };
    const r = await buyers[name]!(w, "/v2/quote", { paymentJournal: journal });
    assert.deepEqual([r.status, r.paymentState], ["paid", "paid"], name);
    assert.ok(puts > 1);
  }
});

test("a seller's very large terms do not break the payment header", async () => {
  const w = world();
  let sent = "";
  const fetchFn = async (input: Any, init: Any) => {
    const paid = new Headers(init?.headers).get("payment-signature");
    if (paid !== null) {
      sent = paid;
      return new Response("ok");
    }
    const res = await w.fetch(input, init);
    const terms = res.headers.get("payment-required");
    if (terms === null) return res;
    const body = JSON.parse(Buffer.from(terms, "base64").toString());
    for (const a of body.accepts) a.extra = { ...a.extra, note: "x".repeat(400_000) };
    const headers = new Headers(res.headers);
    headers.set("payment-required", Buffer.from(JSON.stringify(body)).toString("base64"));
    return new Response(null, { status: 402, headers });
  };
  const r = await buyers.payOrRefuse!(w, "/v2/quote", { fetch: fetchFn });
  assert.equal(r.signed, true);
  assert.ok(sent.length > 400_000, "the signed payment reached the seller");
});

test("a fetch of your own that gives no stream is read with the same limits", async () => {
  const { readPaidAnswer } = await load("paid-answer.js");
  const big = await readPaidAnswer({ status: 200, headers: new Headers(), arrayBuffer: async () => new Uint8Array(10).fill(65).buffer }, { maxBytes: 4 });
  assert.equal(big.reading, "too_large");
  assert.equal(await big.response.text(), "AAAA");
  const slow = await readPaidAnswer({ status: 200, headers: new Headers(), text: () => new Promise(() => {}) }, { timeoutMs: 20 });
  assert.equal(slow.reading, "late");
});

test("a reader that takes over the bytes of one copy leaves the other copy whole", async () => {
  const { answerFromBytes } = await load("paid-answer.js");
  const answer = answerFromBytes(new Response("x"), [new TextEncoder().encode("hello")]);
  const { value } = await answer.clone().body.getReader().read();
  structuredClone(value, { transfer: [value.buffer] });
  assert.equal(await answer.text(), "hello");
});

test("a HEAD answer has no body and is complete, so the next one is a new purchase", async () => {
  const w = world();
  for (let i = 1; i <= 2; i += 1) {
    const r = await buyers.payOrRefuse!(w, "/v2/empty", { method: "HEAD" });
    assert.equal(r.status, "paid");
    assert.ok(!r.reasonCodes.includes("answer_empty"));
    assert.equal(w.moved(), PRICE * BigInt(i));
  }
});

test("allowRepeatPayment does not sign while the first purchase is still being read", async () => {
  const w = world();
  const first = buyers.payOrRefuse!(w, "/v2/stall", { responseBodyTimeoutMs: 600 });
  while (w.moved() === 0n) await new Promise((r) => setTimeout(r, 5));
  const second = await buyers.payOrRefuse!(w, "/v2/stall", { allowRepeatPayment: true });
  assert.equal(second.paymentState, "may_have_paid");
  await first;
  assert.equal(w.moved(), PRICE);
});

test("a journal of your own gets the state unsigned, and the next call pays", async () => {
  for (const over of [{}, { idempotencyKey: "job-3" }]) {
    for (const name of ["safePay", "pay"]) {
      const w = world();
      const rows = new Map<string, Any>();
      const o = { ...over, paymentJournal: { get: async (k: string) => rows.get(k) ?? null, put: async (k: string, r: Any) => void rows.set(k, r) } };
      const refusing = { address: w.buyer.address, signTypedData: async () => { throw new Error("user rejected"); } };
      await buyers[name]!(w, "/v2/quote", { ...o, account: refusing }).catch(() => undefined);
      assert.deepEqual([...rows.values()].map((r) => r.state), ["unsigned"]);
      (await load("payment-guard.js")).resetPaymentGuardForTests();
      assert.equal((await buyers[name]!(w, "/v2/quote", o)).status, "paid", `${name} ${JSON.stringify(over)}`);
      assert.equal(w.moved(), PRICE);
    }
  }
});

test("without a journal too, a repeat the wallet declines keeps the earlier purchase held", async () => {
  const w = world();
  await buyers.payOrRefuse!(w, "/v2/cut");
  const refusing = { address: w.buyer.address, signTypedData: async () => { throw new Error("user rejected"); } };
  await buyers.payOrRefuse!(w, "/v2/cut", { account: refusing, allowRepeatPayment: true }).catch(() => undefined);
  assert.equal((await buyers.payOrRefuse!(w, "/v2/cut")).paymentState, "paid");
  assert.equal(w.moved(), PRICE);
});

test("findAndPay: a cut answer ends the job, and running it again pays nothing", async () => {
  const { findAndPay } = await load("index.js");
  for (const [fault, reason] of [["cut", "incomplete_body"], ["empty", "empty_body"], ["s999", "status_not_2xx"]]) {
    const w = world();
    const find = async (input: Any, init: Any) =>
      String(input).includes("/api/v1/find")
        ? Response.json({ alternatives: [{ url: `${SELLER}/v2/${fault}` }, { url: `${SELLER}/v2/quote` }] })
        : w.fetch(input, init);
    const go = () => findAndPay({ q: "quote" }, undefined, { account: w.buyer, fetch: find, maxUsd: 0.05, ...limits });
    const first = await go();
    assert.equal(first.paymentState, "paid", fault);
    assert.equal(first.undelivered[0].reason, reason);
    await go();
    assert.equal(w.moved(), PRICE, fault);
  }
});

test("a node behind the block whose time was read cannot make a payment look unused", async () => {
  const { checkJournalRecord } = await load("safe-pay-journal.js");
  const record = {
    idempotencyKey: "k", resource: "https://s.example", network: "eip155:8453", chainId: 8453, payer: `0x${"1".repeat(40)}`, payTo: `0x${"2".repeat(40)}`,
    asset: `0x${"3".repeat(40)}`, amount: "1", nonce: `0x${"4".repeat(64)}`, validAfter: "0", validBefore: "100", recordedAt: new Date().toISOString(), state: "failed", txHash: null,
  };
  const asked: unknown[] = [];
  const rpc = async (method: string, params: unknown[]) => {
    if (method === "eth_getBlockByNumber") return { number: "0x10", timestamp: "0x65" };
    asked.push(params[1]);
    if (params[1] === "0x10") throw new Error("header not found");
    return `0x${"0".repeat(64)}`; // what the older node says about "latest"
  };
  assert.deepEqual(await checkJournalRecord(record, { network: "base", rpc }), { kind: "unverified", reason: "journal_rpc_unreadable" });
  assert.deepEqual(asked, ["0x10"]);
});

test("a damaged journal file stops a call for a day, then goes. A named job stays stopped", async () => {
  const { createFilePaymentJournal, safePay } = await load("index.js");
  const { resetPaymentGuardForTests } = await load("payment-guard.js");
  for (const damage of ["{", '{"payer":1}']) {
    const w = world();
    const dir = vet402TmpDir("bad");
    const o = { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, paymentJournal: createFilePaymentJournal(dir), ...limits };
    await safePay(`${SELLER}/v2/drop`, undefined, o);
    const file = join(dir, readdirSync(dir)[0]!);
    assert.match(readFileSync(file, "utf8"), /nonce/);
    writeFileSync(file, damage);
    resetPaymentGuardForTests();
    assert.equal((await safePay(`${SELLER}/v2/drop`, undefined, o)).status, "authorization_pending");
    const old = Date.now() / 1000 - 25 * 3600;
    utimesSync(file, old, old);
    await safePay(`${SELLER}/v2/drop`, undefined, o);
    assert.equal(w.moved(), PRICE * 2n);
  }
  const dir = vet402TmpDir("bad");
  const journal = createFilePaymentJournal(dir);
  const w = world();
  await safePay(`${SELLER}/v2/drop`, undefined, { account: w.buyer, fetch: w.fetch, maxUsd: 0.05, paymentJournal: journal, idempotencyKey: "job", ...limits });
  const file = join(dir, readdirSync(dir)[0]!);
  writeFileSync(file, "{");
  utimesSync(file, 1, 1);
  await assert.rejects(async () => journal.get("job"));
});

for (const name of ["langchain", "ai-sdk", "agentkit"] as const) {
  const skip =
    !existsSync(resolve("packages", name, "node_modules/@vet402/sdk")) ? `packages/${name} is not installed` : false;
  test(`${name}: may_have_paid with answer_empty never says the money moved in guidance`, { skip }, async () => {
    const w = world();
    w.chain.down = true;
  const opts = { account: w.buyer, fetch: w.fetch, allowedHosts: ["seller.example"], maxUsd: 0.05, ...limits };
    const mod = await import(resolve("packages", name, "dist/index.js"));
    const run =
      name === "agentkit"
        ? async (args: Any) => {
            const action = mod.vet402ActionProvider(opts).getActions({}).find((a: Any) => a.name === "Vet402ActionProvider_vet402_pay");
            return JSON.parse(await action.invoke(args));
          }
        : name === "ai-sdk"
          ? async (args: Any) => mod.vet402PayTool(opts).execute(args, {})
          : async (args: Any) => JSON.parse(await mod.vet402PayTool(opts).invoke(args));
    const r = await run({ url: `${SELLER}/v2/s204.norsp` });
    assert.equal(r.paymentState, "may_have_paid");
    assert.ok(r.reasonCodes.includes("answer_empty"));
    assert.doesNotMatch(r.guidance, /The money moved/);
    assert.equal(w.moved(), PRICE);
  });
}

test("limits that are not whole positive numbers are refused before anything is sent", async () => {
  const w = world();
  for (const over of [{ maxResponseBytes: 0 }, { responseBodyTimeoutMs: 1.5 }]) {
    for (const name of ["safePay", "pay", "payOrRefuse"]) await assert.rejects(buyers[name]!(w, "/v2/quote", over), /invalid_(max_response_bytes|response_body_timeout_ms)/);
  }
  assert.equal(w.seen.seller.length, 0);
});
