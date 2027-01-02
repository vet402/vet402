import "./_fresh-guard.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, parseAbi } from "viem";
import { termsId, validateTerms } from "../dist/one-approval/terms.js";
import { BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_USDC } from "../dist/one-approval/constants.js";
import { runGoalStep, goalFileStore, networkForTerms } from "../dist/one-approval/goal-run.js";
import { candidatesFromFind } from "../dist/one-approval/candidates-find.js";
import { deliveryFromAnswer } from "../dist/one-approval/delivery-answer.js";
import { sellerOf } from "../dist/one-approval/seller-x402.js";
import { nameOf } from "../dist/one-approval/revision-files.js";

const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SPENDER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const pay = (n) => `0x${String(n).repeat(40)}`;
const url = (n) => `https://shop-${n}.example/x`;
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const END = NOW + 86_400_000;
const TERMS = validateTerms({ owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "30000", expires_at_ms: END, purpose: "find goal" }, NOW).terms;
const NET = networkForTerms(TERMS);
const CAP = "10000";
const GOAL = { id: "goal-find", network: NET, token: BASE_SEPOLIA_USDC, total_units: "30000", max_per_call_units: CAP, max_attempts: 3, deadline_ms: END };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const ROOT = mkdtempSync(join(tmpdir(), "oa-find-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let folders = 0;
const folder = () => join(ROOT, `f${++folders}`);
const id = (url) => nameOf(url);

const row = (n, over = {}) => ({
  url: url(n),
  check: { recommendation: "ALLOW" },
  pay_with: { accept: { scheme: "exact", network: NET, asset: BASE_SEPOLIA_USDC, amount: CAP, pay_to: pay(n) } },
  ...over,
});

const challenge = (n, over = {}) => new Response("{}", {
  status: 402,
  headers: { "payment-required": b64({ x402Version: 2, accepts: [{ scheme: "exact", network: NET, asset: BASE_SEPOLIA_USDC, amount: CAP, payTo: pay(n), extra: { name: "USDC", version: "2" } }] }) },
});

function shopFetch(plan) {
  return async (input, init) => {
    const raw = String(input instanceof Request ? input.url : input);
    if (raw.includes("/api/v1/find")) {
      return new Response(JSON.stringify({ alternatives: plan.find }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const u = new URL(raw);
    const n = Number(u.hostname.match(/shop-(\d)/)?.[1]);
    const shop = plan.shops[n];
    if (!shop) return new Response("missing", { status: 404 });
    const signed = new Headers(init?.headers).get("payment-signature");
    if (signed === null) {
      if (shop.probeStatus === 403) return new Response("", { status: 403 });
      const probe = shop.probe402?.(n) ?? challenge(n, shop.probeOver);
      return probe;
    }
    const paid = shop.paid?.(n, init) ?? new Response(shop.body ?? "{}", { status: shop.status ?? 200, headers: { "payment-response": b64({ success: true, transaction: `0x${String(n).padStart(64, "0")}`, network: NET, payer: SPENDER }) } });
    return paid;
  };
}

const listOf = (find, offers, over = {}) => {
  const asked = [];
  const fetch = async (input, init) => {
    asked.push({ url: String(input), init });
    if (String(input).includes("/find?")) return find instanceof Response ? find : Response.json({ alternatives: find });
    const offer = offers[Number(/shop-(\d+)/.exec(String(input))[1])];
    if (offer === undefined) throw new Error("no such shop");
    return typeof offer === "function" ? offer(init) : new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts: [].concat(offer) }) } });
  };
  const read = candidatesFromFind({ fetch, query: { q: "weather" }, request: { method: "GET" }, terms: TERMS, maxPerCallUnits: CAP, ...over });
  return { read, asked };
};
const offer = (n, over = {}) => ({ scheme: "exact", network: NET, asset: BASE_SEPOLIA_USDC, amount: CAP, payTo: pay(n), ...over });

test("a shop becomes a candidate with the live price and payee, and with vet402's own answer", async () => {
  const { read, asked } = listOf([row(1, { check: { recommendation: "WARN" } })], { 1: [offer(9), offer(1, { amount: "10001" }), offer(1, { amount: "70" })] });
  const want = [{ id: nameOf(url(1)), url: url(1), pay_to: pay(1), network: NET, token: TERMS.token, price_units: "70", refundable: false, verdict: "WARN" }];
  assert.deepEqual(await read(), want);
  assert.deepEqual(await read(), want);
  const search = new URL(asked[0].url);
  assert.deepEqual([search.origin + search.pathname, Object.fromEntries(search.searchParams)], ["https://vet402.com/api/v1/find", { q: "weather", pay_network: NET, pay_asset: TERMS.token }]);
  assert.deepEqual(asked.map((a) => a.init.redirect), ["error", "error", "error", "error"]);
});

for (const [what, live] of [
  ["another payee", offer(9)], ["a price over the limit", offer(1, { amount: "10001" })], ["a price of zero", offer(1, { amount: "0" })],
  ["another network", offer(1, { network: "eip155:8453" })], ["another token", offer(1, { asset: pay(7) })], ["another scheme", offer(1, { scheme: "upto" })],
  ["an answer without payment", () => new Response("{}", { status: 200, headers: { "payment-required": b64({ x402Version: 2, accepts: [offer(1)] }) } })],
  ["an unreadable 402", () => new Response("{}", { status: 402 })],
]) {
  test(`a live shop with ${what} is left out, and the next one stays`, async () => {
    const list = await listOf([row(1), row(2)], { 1: live, 2: offer(2) }).read();
    assert.deepEqual(list.map((c) => c.url), [url(2)]);
  });
}

test("a row with a refund, no vet402 answer, no payee or no https is never asked", async () => {
  const { read, asked } = listOf([row(1, { protect_refund: "available" }), row(1, { check: {} }), row(1, { pay_with: null }), row(1, { url: "http://shop-1.example/x" }), null], { 1: offer(1) });
  assert.deepEqual(await read(), []);
  assert.equal(asked.length, 1);
});

test("a refund on one row leaves the URL out, whatever the order and the spelling of the field", async () => {
  for (const field of ["protect_refund", "protectRefund"]) {
    const refund = row(1, { [field]: "available" });
    for (const find of [[refund, row(1), row(2)], [row(1), refund, row(2)]]) {
      const { read, asked } = listOf(find, { 1: offer(1), 2: offer(2) });
      assert.deepEqual((await read()).map((c) => c.url), [url(2)]);
      assert.equal(asked.length, 2);
    }
  }
});

test("a row whose url is not text takes no part, so it cannot remove a shop", async () => {
  for (const field of ["protect_refund", "protectRefund"]) {
    const odd = row(1, { url: [url(1)], [field]: "available", check: { recommendation: "BLOCK" } });
    for (const find of [[odd, row(1), row(2)], [row(1), odd, row(2)]]) {
      const { read, asked } = listOf(find, { 1: offer(1), 2: offer(2) });
      assert.deepEqual((await read()).map((c) => [c.url, c.verdict]), [[url(1), "ALLOW"], [url(2), "ALLOW"]]);
      assert.equal(asked.length, 3);
    }
  }
});

test("a BLOCK on any row of a URL stands, whatever the order", async () => {
  const block = row(1, { check: { recommendation: "BLOCK" } });
  for (const find of [[block, row(1)], [row(1), block]]) {
    const { read } = listOf(find, { 1: offer(1) });
    assert.deepEqual((await read()).map((c) => c.verdict), ["BLOCK"]);
  }
});

test("the stricter vet402 verdict wins for the same URL and payee, whatever the order", async () => {
  const warn = row(1, { check: { recommendation: "WARN" } });
  const other = row(1, { check: { recommendation: "SOMETHING_NEW" } });
  for (const [find, verdict] of [[[row(1), warn], "WARN"], [[warn, row(1)], "WARN"], [[row(1), other], "SOMETHING_NEW"], [[other, warn], "SOMETHING_NEW"]]) {
    const { read } = listOf(find, { 1: offer(1) });
    assert.deepEqual((await read()).map((c) => c.verdict), [verdict]);
  }
});

test("the lowest amount within the limit is the price", async () => {
  for (const amounts of [["9000", "70", "10001"], ["70", "9000"]]) {
    const { read } = listOf([row(1)], { 1: amounts.map((amount) => offer(1, { amount })) });
    assert.deepEqual((await read()).map((c) => c.price_units), ["70"]);
  }
});

test("at most ten shops are asked, each URL once, in the order of the search", async () => {
  const many = [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const shop = (n) => `0x${String(n).padStart(40, "0")}`;
  const rows = many.map((n) => row(n, { pay_with: { accept: { pay_to: shop(n) } } }));
  const { read, asked } = listOf(rows, Object.fromEntries(many.map((n) => [n, offer(n, { payTo: shop(n) })])));
  assert.deepEqual((await read()).map((c) => c.url), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(url));
  assert.equal(asked.length, 11);
});

test("a search that cannot be read throws, and no shop is an empty list", async () => {
  for (const bad of [new Response("not json"), Response.json({}), Response.json(null), Response.json({ alternatives: [] }, { status: 503 }), new Response(JSON.stringify({ alternatives: [], more: "x".repeat(1_048_576) }))]) {
    await assert.rejects(listOf(bad, {}).read(), /find_unreadable/);
  }
  assert.deepEqual(await listOf([], {}).read(), []);
});

test("a limit, a token or a request that cannot be used is refused before anything is asked", () => {
  assert.throws(() => listOf([], {}, { maxPerCallUnits: "1.5" }), /max_per_call_invalid/);
  assert.throws(() => listOf([], {}, { terms: { ...TERMS, token: pay(7) } }), /unsupported_token/);
  assert.throws(() => listOf([], {}, { request: { method: "GET", body: "x" } }));
});

const JOB = { id: JSON.stringify(["g", "c1"]), units: 1000n, pay_to: pay(1), url: url(1) };
const cut = () => {
  let sent = false;
  return new Response(new ReadableStream({ pull(c) { if (sent) c.error(new Error("gone")); else { sent = true; c.enqueue(new TextEncoder().encode("half")); } } }));
};
for (const [what, answer, state, kept] of [
  ["a whole answer", () => new Response("{}"), "delivered", "{}"],
  ["an empty answer", () => new Response(""), "not_delivered", ""],
  ["a blank answer", () => new Response(" \n"), "not_delivered", " \n"],
  ["202", () => new Response("{}", { status: 202 }), "unknown", "{}"],
  ["an answer that broke off", cut, "unknown", "half"],
  ["an answer over the limit", () => new Response("x".repeat(101)), "unknown", null],
]) {
  test(`${what} is ${state}`, async () => {
    const dir = folder();
    const first = deliveryFromAnswer({ folder: dir, maxBodyBytes: 100 });
    assert.deepEqual([await first.read(JOB.id), await first.readBody(JOB.id)], [null, null]);
    await first.onAnswer(JOB, answer());
    await first.onAnswer(JOB, new Response("later", { status: state === "delivered" ? 500 : 200 }));
    const again = deliveryFromAnswer({ folder: dir });
    assert.deepEqual(await again.read(JOB.id), { state });
    if (kept !== null) assert.equal(Buffer.from(await again.readBody(JOB.id)).toString(), kept);
  });
}

test("a file that was changed or is for another job is an error", async () => {
  const dir = folder();
  const delivery = deliveryFromAnswer({ folder: dir });
  await delivery.onAnswer(JOB, new Response("{}"));
  const file = join(dir, `${nameOf(JOB.id)}.1.json`);
  const good = JSON.parse(readFileSync(file, "utf8"));
  for (const change of [{ job_id: "other" }, { body_base64: "e30w" }, { state: "fine" }, { more: 1 }, { v: 2 }]) {
    writeFileSync(file, JSON.stringify({ ...good, ...change }));
    await assert.rejects(delivery.read(JOB.id), /delivery_row_invalid/);
    await assert.rejects(delivery.readBody(JOB.id), /delivery_row_invalid/);
  }
});

const ABI = parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)", "function transfer(address to, uint256 amount) returns (bool)"]);
const ID = (n) => JSON.stringify([GOAL.id, id(url(n))]);

test("end to end: refuse, empty answer, then deliver with two signatures", async () => {
  const signs = [];
  const account = {
    address: SPENDER,
    signTypedData: async (typed) => {
      signs.push(typed);
      return `0x${"cc".repeat(65)}`;
    },
  };
  let sellerProbeHits = 0;
  const plan = {
    find: [row(1), row(2), row(3)],
    shops: {
      1: {
        sellerProbe: () => {
          sellerProbeHits += 1;
          return new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts: [] }) } });
        },
      },
      2: { body: "" },
      3: { body: JSON.stringify({ ok: true, n: 1 }) },
    },
  };
  const listFetch = shopFetch(plan);
  const fetchFn = async (input, init) => {
    const raw = String(input instanceof Request ? input.url : input);
    if (raw.includes("/api/v1/find")) return listFetch(input, init);
    const n = Number(new URL(raw).hostname.match(/shop-(\d)/)?.[1]);
    const shop = plan.shops[n];
    const signed = new Headers(init?.headers).get("payment-signature");
    if (signed === null && typeof shop?.sellerProbe === "function") return shop.sellerProbe(n);
    return listFetch(input, init);
  };
  const deliveryDir = folder();
  const delivery = deliveryFromAnswer({ folder: deliveryDir });
  const goals = new Map();
  const jobs = new Map();
  const store = (rows, idOf) => ({
    read: async (rid) => structuredClone(rows.get(rid) ?? null),
    swap: async (rev, next) => {
      if ((rows.get(idOf(next))?.rev ?? null) !== rev) return false;
      rows.set(idOf(next), structuredClone(next));
      return true;
    },
  });
  const g = store(goals, (r) => r.goal.id);
  const j = store(jobs, (r) => r.job.id);
  const txs = [];
  const w = {
    terms: TERMS,
    goal: GOAL,
    goalStore: { read: g.read, compareAndSwap: g.swap },
    jobStore: {
      read: j.read,
      compareAndSwap: j.swap,
      others: async () => ({ spentUnits: 0n, inFlight: false }),
    },
    delivery,
    chain: {
      readAllowances: async () => ({ permit2Amount: 30_000n, permit2ExpirationSec: BigInt(END / 1000), erc20AllowanceToPermit2: 30_000n, ownerBalance: 50_000n }),
      send: async ({ data }) => {
        const { functionName, args } = decodeFunctionData({ abi: ABI, data });
        const pull = functionName === "transferFrom";
        const units = pull ? args[2] : args[1];
        txs.push({ pull, units });
        return `0x${String(txs.length).padStart(64, "0")}`;
      },
      receiptOf: async (tx) => "success",
      movedUnits: async (tx) => txs[Number(tx) - 1].units,
    },
    seller: sellerOf({ account, fetch: fetchFn, terms: TERMS, request: { method: "GET" }, onAnswer: delivery.onAnswer }),
    candidates: candidatesFromFind({ fetch: listFetch, query: { q: "weather" }, request: { method: "GET" }, terms: TERMS, maxPerCallUnits: CAP }),
  };
  let end;
  for (let i = 0; i < 50; i++) {
    end = await runGoalStep(w, { nowMs: NOW });
    if (!end.ok || end.next.next !== "continue") break;
  }
  assert.equal(end.ok, true);
  assert.equal(end.next.next, "done");
  assert.equal(signs.length, 2);
  for (const typed of signs) {
    const val = BigInt(typed.message.value);
    assert.ok(val <= BigInt(CAP));
  }
  const won = end.record.attempts.find((a) => a.candidate_id === end.next.candidate_id);
  const body = await delivery.readBody(won.job_id);
  assert.ok(body && body.length > 0);
  const parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  assert.equal(parsed.ok, true);
});

test("end to end: a shop that changes pay_to before sign gets no signature", async () => {
  const fetchFind = shopFetch({ find: [row(1)], shops: { 1: {} } });
  const list = await candidatesFromFind({ fetch: fetchFind, query: { q: "weather" }, request: { method: "GET" }, terms: TERMS, maxPerCallUnits: CAP })();
  assert.equal(list.length, 1);
  const signs = [];
  const seller = sellerOf({
    account: {
      address: SPENDER,
      signTypedData: async (t) => { signs.push(t); return `0x${"dd".repeat(65)}`; },
    },
    fetch: async (input, init) => {
      const raw = String(input);
      if (raw.includes("/find")) return fetchFind(input, init);
      if (new Headers(init?.headers).has("payment-signature")) {
        return new Response("{}", { status: 200, headers: { "payment-response": b64({ success: true, transaction: `0x${"11".repeat(32)}`, network: NET }) } });
      }
      return new Response("{}", { status: 402, headers: { "payment-required": b64({ x402Version: 2, accepts: [{ scheme: "exact", network: NET, asset: BASE_SEPOLIA_USDC, amount: CAP, payTo: pay(2) }] }) } });
    },
    terms: TERMS,
    request: { method: "GET" },
  });
  const out = await seller.pay({ id: "j", units: BigInt(CAP), pay_to: pay(1), url: url(1) });
  assert.equal(out.state, "rejected_before_send");
  assert.equal(signs.length, 0);
});