// S11: gather seller setup input (no DB, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatherSellerSetup, type GatherDeps, type GatherTerms } from "@/lib/seller-setup/gather";
import { sellerSetup, type Offer, type SetupPart } from "@/lib/seller-setup/plan";

const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SHOP = `0x${"aB".repeat(20)}`;
const URL = "https://shop.example/api/item";
const METHOD = "POST";
const T = 1_700_000_000_000;

const offer = (o: Partial<Offer> = {}): Offer => ({
  network: BASE,
  asset: USDC,
  pay_to: SHOP,
  amount: "10000",
  ...o,
});

const deps = (over: Partial<GatherDeps> = {}): GatherDeps => ({
  readTerms: async () => ({ problems: [], offers: [offer()] }),
  readRegistration: async () => ({
    registered: true,
    takes_new: true,
    pay_to: SHOP.toLowerCase(),
    network: BASE,
    changed_at_ms: T,
  }),
  receiptsOpen: () => true,
  readReceipts: async () => ({ issued: true, changed_at_ms: T + 1 }),
  invoicesOpen: () => true,
  readInvoicePage: async () => ({ page_url: "https://pay.example/1", changed_at_ms: T + 2 }),
  readHistory: async () => ({
    test_buy: {
      network: BASE,
      asset: USDC.toLowerCase(),
      pay_to: SHOP.toLowerCase(),
      delivered: true,
      bought_at_ms: T + 5,
    },
    terms_changed_at_ms: T,
  }),
  nowMs: () => T + 100,
  ...over,
});

async function gathered(over: Partial<GatherDeps> = {}, skip?: ("receipts" | "invoices")[]) {
  const r = await gatherSellerSetup({ url: URL, method: METHOD, skip }, deps(over));
  assert.equal(r.ok, true);
  return r;
}

test("invalid url or method rejects before any reader runs", async () => {
  let calls = 0;
  const touch = () => {
    calls += 1;
    return Promise.resolve({ problems: [], offers: [offer()] } as GatherTerms);
  };
  const d = deps({ readTerms: touch, readRegistration: touch as unknown as GatherDeps["readRegistration"] });
  for (const [url, method, field] of [
    ["http://shop.example/x", "GET", "url"],
    ["https://user:secret@shop.example/x", "GET", "url"],
    [URL, "PUT", "method"],
  ] as const) {
    calls = 0;
    const r = await gatherSellerSetup({ url, method }, d);
    assert.equal(r.ok, false);
    if (r.ok) continue;
    assert.ok(r.problems.includes(field));
    assert.equal(calls, 0);
  }
});

const parts: { name: string; key: keyof GatherDeps; set: (d: GatherDeps) => void }[] = [
  { name: "terms", key: "readTerms", set: (d) => { d.readTerms = async () => "unread"; } },
  { name: "protect", key: "readRegistration", set: (d) => { d.readRegistration = async () => "unread"; } },
  { name: "receipts", key: "readReceipts", set: (d) => { d.readReceipts = async () => "unread"; } },
  { name: "invoices", key: "readInvoicePage", set: (d) => { d.readInvoicePage = async () => "unread"; } },
  { name: "history", key: "readHistory", set: (d) => { d.readHistory = async () => "unread"; } },
];

test("five readable parts feed sellerSetup, and nothing is left to do", async () => {
  const r = await gathered();
  assert.ok(r.ok && r.plan.ok);
  assert.deepEqual(r.plan.next, { done: true });
});

test("only the named fields go on, so text that came with them does not", async () => {
  const extra = (o: object) => ({ ...o, memo: "secret=abc" });
  const d = deps();
  const r = await gathered({
    readTerms: async () => extra({ problems: [], offers: [extra(offer())] }) as never,
    readRegistration: async () => extra((await d.readRegistration(URL, METHOD)) as object) as never,
    readReceipts: async () => extra((await d.readReceipts(URL, METHOD)) as object) as never,
    readInvoicePage: async () => extra((await d.readInvoicePage(URL, METHOD)) as object) as never,
    readHistory: async () => {
      const h = (await d.readHistory(URL, METHOD, null)) as { test_buy: object };
      return extra({ ...h, test_buy: extra(h.test_buy) }) as never;
    },
  });
  assert.ok(r.ok && r.plan.ok);
  assert.ok(!JSON.stringify(r).includes("secret"));
  assert.deepEqual(r.plan.next, { done: true });
  assert.deepEqual(r, await gathered());
});

test("one offer of another shape leaves the terms unread, and a bad purchase leaves the terms readable", async () => {
  const bad = await gathered({ readTerms: async () => ({ problems: [], offers: [offer(), { ...offer(), amount: 5 } as never] }) });
  assert.ok(bad.ok);
  assert.equal(bad.input.terms, "unread");
  const buy = await gathered({ readHistory: async () => ({ test_buy: { network: BASE } as never, terms_changed_at_ms: T }) });
  assert.ok(buy.ok);
  assert.equal(buy.input.test_buy, "unread");
  assert.notEqual(buy.input.terms, "unread");
});

test("a value the plan refuses leaves its own part unread", async () => {
  const r = await gathered({ readReceipts: async () => ({ issued: true, changed_at_ms: -1 }) });
  assert.ok(r.ok && r.plan.ok);
  assert.equal(r.input.receipts, "unread");
  assert.deepEqual(r.plan.next, { part: "receipts", action: "read_again" });
});

test("a clock that throws or is not whole is named, and nothing throws", async () => {
  for (const nowMs of [() => { throw new Error(URL); }, () => 1.5, () => Number.NaN]) {
    assert.deepEqual(await gatherSellerSetup({ url: URL, method: METHOD }, deps({ nowMs })), { ok: false, problems: ["now"] });
  }
});

for (const part of parts) {

  test(`${part.name}: failure becomes unread`, async () => {
    const d = deps();
    part.set(d);
    const r = await gatherSellerSetup({ url: URL, method: METHOD }, d);
    assert.equal(r.ok, true);
    const plan = sellerSetup(r.ok ? r.input : {});
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const p = plan.steps.find((s) => s.part === (part.name === "history" ? "test_buy" : (part.name as SetupPart)));
    assert.equal(p?.state, "unread");
  });

  test(`${part.name}: thrown errors become unread without leaking the url`, async () => {
    const d = deps({
      [part.key]: async () => {
        throw new Error(`failed at ${URL} with secret=abc`);
      },
    } as Partial<GatherDeps>);
    const r = await gatherSellerSetup({ url: URL, method: METHOD }, d);
    assert.equal(r.ok, true);
    const text = JSON.stringify(r);
    assert.ok(!text.includes(URL));
    assert.ok(!text.includes("secret"));
  });

  test(`${part.name}: another shape leaves only its own part unread`, async () => {
    const own = part.name === "history" ? "test_buy" : part.name;
    for (const bad of [null, undefined, 7, "ok", [], {}, { changed_at_ms: -1 }, { offers: [{}], problems: [], registered: true, test_buy: {}, terms_changed_at_ms: 1.5 }]) {
      const r = await gatherSellerSetup({ url: URL, method: METHOD }, deps({ [part.key]: async () => bad } as unknown as Partial<GatherDeps>));
      assert.ok(r.ok && r.plan.ok, `${part.name} ${JSON.stringify(bad)}`);
      assert.equal(r.plan.steps.find((s) => s.part === own)?.state, "unread", JSON.stringify(bad));
      // The time of the terms comes from the history, and the wallet of Protect is compared with the terms.
      const others = r.plan.steps.filter((s) => s.part !== own && s.part !== "terms" && s.part !== "test_buy");
      if (part.name !== "terms" && part.name !== "history") for (const s of others) assert.equal(s.state, "done", `${part.name} ${s.part}`);
      assert.deepEqual(r.plan.next, { part: part.name === "history" || part.name === "terms" ? "terms" : own, action: "read_again" });
    }
  });

  test(`${part.name}: a throw before the promise leaves only its own part unread`, async () => {
    const r = await gatherSellerSetup({ url: URL, method: METHOD }, deps({ [part.key]: () => { throw new Error(URL); } } as Partial<GatherDeps>));
    assert.ok(r.ok && r.plan.ok);
    assert.equal(r.plan.steps.find((s) => s.part === (part.name === "history" ? "test_buy" : part.name))?.state, "unread");
    assert.ok(!JSON.stringify(r).includes(URL));
  });
}

test("a flag that cannot be read leaves its part unread and is not read as off", async () => {
  const r = await gathered({ receiptsOpen: () => { throw new Error("x"); } });
  assert.ok(r.ok && r.plan.ok);
  assert.equal(r.plan.steps.find((s) => s.part === "receipts")?.state, "unread");
});

test("a shop vet402 never saw can go on: the terms are done and the first purchase is next", async () => {
  const r = await gathered({ readHistory: async () => ({ test_buy: null, terms_changed_at_ms: null }) });
  assert.ok(r.ok && r.plan.ok);
  assert.equal(r.plan.steps[0].state, "done");
  assert.deepEqual(r.plan.next, { part: "test_buy", action: "do" });
});

test("offers that no earlier record shows are new now, so an older purchase does not count", async () => {
  const buy = { network: BASE, asset: USDC, pay_to: SHOP, delivered: true, bought_at_ms: T + 50 };
  const r = await gathered({ readHistory: async () => ({ test_buy: buy, terms_changed_at_ms: null }) });
  assert.ok(r.ok && r.plan.ok);
  assert.equal(r.plan.steps.find((s) => s.part === "test_buy")?.reason, "older_than_last_change");
});

test("text a seller wrote does not pass as a problem code", async () => {
  const r = await gathered({ readTerms: async () => ({ problems: ["no_amount", "Visit https://evil.example", "A".repeat(99)], offers: [offer()] }) });
  assert.ok(r.ok && r.input.terms !== "unread");
  assert.deepEqual(r.input.terms.problems, ["no_amount", "other_problem", "other_problem"]);
});

test("a target of another type is refused, and nothing throws", async () => {
  for (const t of [null, undefined, {}, { url: 1, method: 2 }, { url: URL }, { url: "https://127.0.0.1/x", method: "GET" }, { url: "https://a.internal/x", method: "GET" }]) {
    const r = await gatherSellerSetup(t as never, deps({ readTerms: async () => assert.fail("read") }));
    assert.equal(r.ok, false, JSON.stringify(t));
  }
});

test("readers that do not need each other start at once", async () => {
  const started: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((ok) => { open = ok; });
  const d = deps();
  for (const k of ["readTerms", "readRegistration", "readReceipts", "readInvoicePage"] as const) {
    const real = d[k] as (u: string, m: string) => Promise<unknown>;
    (d as Record<string, unknown>)[k] = async (u: string, m: string) => { started.push(k); await gate; return real(u, m); };
  }
  const run = gatherSellerSetup({ url: URL, method: "post" }, d);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(started.length, 4);
  open();
  const r = await run;
  assert.ok(r.ok && r.plan.ok);
  assert.deepEqual(r.plan.next, { done: true });
});

test("receipts and invoices are not read when their flag is off", async () => {
  let receiptCalls = 0;
  let invoiceCalls = 0;
  await gathered({
    receiptsOpen: () => false,
    invoicesOpen: () => false,
    readReceipts: async () => {
      receiptCalls += 1;
      return { issued: false, changed_at_ms: 0 };
    },
    readInvoicePage: async () => {
      invoiceCalls += 1;
      return { page_url: null, changed_at_ms: 0 };
    },
  });
  assert.equal(receiptCalls, 0);
  assert.equal(invoiceCalls, 0);
});

test("terms changed_at_ms comes from history when readTerms omits it", async () => {
  const r = await gathered({
    readTerms: async () => ({ problems: [], offers: [offer()] }),
    readHistory: async () => ({ test_buy: null, terms_changed_at_ms: T + 7 }),
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.input.terms !== "unread" && r.input.terms.changed_at_ms, T + 7);
});

test("a reader that times out (throws) becomes unread", async () => {
  const r = await gathered({
    readInvoicePage: async () => {
      await new Promise((_r, reject) => setTimeout(() => reject(new Error("timeout")), 15));
      return { page_url: null, changed_at_ms: 0 };
    },
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const plan = sellerSetup(r.input);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.steps.find((s) => s.part === "invoices")?.state, "unread");
});